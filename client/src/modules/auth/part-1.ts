// sessionDae/client/src/modules/auth/part-1.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：auth — 登录与本地配置：登录门、飞书/设备码登录（relay 模式）、本地配置面板及其状态。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import { Helper_36_I } from "../composer/part-1.ts";
import { Feedback_546_l6, Helper_37_L, Helper_38_ge } from "../feedback/part-1.ts";
import { GearRingIcon, Icon_532Icon, Icon_542Icon, Icon_543Icon } from "../icons/part-1.ts";
import { ApiFetch, Helper_243_dl, Helper_533_h3, Helper_534_g3, Nodes_137_bi } from "../nodes/part-1.ts";
import { Helper_138_xi, Helper_140_Ci, Helper_141_wi, Helper_241_ll, Helper_245_pl, Helper_246_ml, Helper_249_xl, Helper_250_Sl, Helper_262_yu, Helper_266_Cu, Set_Util_256_au, Set_Util_256_cu, Set_Util_256_lu, Set_Util_256_ou, Set_Util_256_uu, Set_Util_259_hu, Util_256_au, Util_256_cu, Util_256_iu, Util_256_lu, Util_256_ou, Util_256_ru, Util_256_su, Util_256_tu, Util_256_uu, Util_259_mu, Util_259_pu } from "../shared/part-1.ts";
import { Set_Util_535_3, Set_Util_535_v3, Util_535_b3, Util_535_y3 } from "../shared/part-2.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { CreateStore_, Helper_258_fu, Helper_261_vu, Helper_263_bu, Helper_265_Su, Helper_271_nd, useModelsStore } from "../store/part-1.ts";

// 飞书网页授权应用凭据（仅 relay 登录模式使用；本地模式不需要）。
// 部署 relay 模式时可通过全局变量或直接修改这两个常量填入。
export var FeishuAppId_ = globalThis.__SESSIONDAE_FEISHU_APP_ID__ ?? "";
export var FeishuRedirectUri_ = globalThis.__SESSIONDAE_FEISHU_REDIRECT_URI__ ?? "";

// ── FunctionDeclaration · Helper_46_we
export function Helper_46_we(e, t, n) {
  if (t.session_id !== e.session_id || t.intent_id !== e.intent_id || t.run_id !== e.run_id) return Helper_37_L(e);
  let r = e.run_owner === `` || t.run_owner === e.run_owner;
  switch (t.result) {
    case `pending`:
      return Helper_37_L(r ? {
        ...e,
        pending_seen: !0
      } : e);
    case `forwarded`:
      return Helper_37_L(e);
    case `legacy_forwarded`:
      return Helper_37_L(r ? {
        ...e,
        legacy: !0
      } : e);
    case `accepted`:
      {
        if (!r) return Helper_37_L(e);
        let t = e.accepted_at ?? n,
          i = e.ack_deadline ?? Math.min(t + 1e4, e.total_deadline);
        return Helper_37_L({
          ...e,
          phase: `acked`,
          send_deadline: null,
          accepted_at: t,
          ack_deadline: i
        });
      }
    case `stale`:
    case `not_running`:
    case `dead`:
      return Helper_38_ge(Helper_36_I(`ended`, n));
    case `rejected`:
    case `timeout`:
      return Helper_38_ge(Helper_36_I(`failed`, n));
    default:
      return Helper_37_L(e);
  }
}

// ── FunctionDeclaration · LoginFile_
export function LoginFile_(e, t, n) {
  switch (e) {
    case 401:
      return `登录已失效，请重新登录后重试`;
    case 403:
      return `当前连接没有在本机打开文件的权限`;
    case 404:
      return t?.includes(`application/json`) ? `本机服务尚未提供文件打开功能，请更新后重试` : `找不到文件 ` + n;
    case 415:
      return `此位置或类型不支持直接打开`;
    case 501:
      return `当前系统不支持默认应用打开`;
    default:
      return `打开失败，请检查默认应用后重试`;
  }
}

// ── FunctionDeclaration · Helper_139_Si
function Helper_139_Si(e) {
  let t = e.user_email ?? e.email;
  return typeof t == `string` && t.length > 0 ? t : null;
}

// ── VariableDeclaration · ApiAuthStatus_Ti, useAuthGateStore
export var ApiAuthStatus_Ti = 0,
  useAuthGateStore = CreateStore_(e => ({
    state: `unknown`,
    claimed: !1,
    email: null,
    instance: null,
    local_token_required: !1,
    key_login_preauth: !1,
    // 本地模式（SESSIONDAE_AUTH_MODE=local）增量字段
    auth_mode: `relay`,
    config_ok: null,
    config_error: null,
    config_path: null,
    local_base_url: null,
    key_alias: ``,
    models_count: 0,
    async Refresh() {
      let t = ++ApiAuthStatus_Ti;
      try {
        let n = await ApiFetch(`/api/auth/status`, {
            signal: AbortSignal.timeout(Nodes_137_bi)
          }),
          r = null,
          i = !1,
          a = null;
        try {
          r = await n.json();
        } catch (e) {
          i = !0, a = e;
        }
        if (t !== ApiAuthStatus_Ti) return;
        if (!n.ok) {
          n.status === 401 && e({
            state: `unauthed`,
            email: null
          });
          return;
        }
        if (i) {
          if (Helper_141_wi(a)) return;
          e({
            state: `unauthed`,
            email: null
          });
          return;
        }
        if (!r || typeof r != `object`) {
          e({
            state: `unauthed`,
            email: null
          });
          return;
        }
        let o = r,
          s = Helper_138_xi(o),
          is_local = o.auth_mode === `local`,
          config_bad = is_local && o.config_ok === !1;
        e({
          state: config_bad ? `local-config` : s ? `authed` : `unauthed`,
          claimed: o.claimed === !0,
          email: s ? Helper_139_Si(o) : null,
          instance: Helper_140_Ci(o),
          local_token_required: o.local_token_required === !0,
          key_login_preauth: o.key_login_preauth === !0,
          auth_mode: is_local ? `local` : `relay`,
          config_ok: typeof o.config_ok == `boolean` ? o.config_ok : null,
          config_error: o.config_error ?? null,
          config_path: o.config_path ?? null,
          local_base_url: o.local_base_url ?? null,
          key_alias: typeof o.key_alias == `string` ? o.key_alias : ``,
          models_count: typeof o.models_count == `number` ? o.models_count : 0
        });
      } catch {}
    },
    MarkUnauthed_() {
      ++ApiAuthStatus_Ti, e({
        state: `unauthed`,
        email: null
      });
    }
  }));

// ── FunctionDeclaration · Helper_238_al
export function Helper_238_al(e) {
  if (!e || typeof e != `object`) return {
    state: `error`,
    error: `Invalid response`
  };
  let t = e;
  return t.logged_in === !0 ? {
    state: `logged-in`,
    mode: t.mode === `key` ? `key` : t.mode === `local` ? `local` : `relay`,
    key_alias: String(t.key_alias ?? ``) || void 0,
    local_base_url: String(t.local_base_url ?? ``) || void 0,
    user_email: String(t.user_email ?? ``),
    user_name: String(t.user_name ?? ``) || void 0,
    user_avatar_url: String(t.user_avatar_url ?? ``) || void 0,
    canon_user_id: String(t.canon_user_id ?? ``) || void 0
  } : `error` in t && t.error ? {
    state: `error`,
    error: String(t.error)
  } : {
    state: `logged-out`
  };
}

// ── FunctionDeclaration · Helper_242_ul
export function Helper_242_ul(e) {
  return `https://open.feishu.cn/open-apis/authen/v1/authorize?${new URLSearchParams({
    app_id: FeishuAppId_,
    redirect_uri: FeishuRedirectUri_,
    response_type: `code`,
    state: e
  }).toString()}`;
}

// ── FunctionDeclaration · Helper_247_hl
function Helper_247_hl(e, t) {
  let n = t && typeof t == `object` && `error` in t ? t.error : null,
    r = typeof n?.axis == `string` ? n.axis : null,
    i = typeof n?.message == `string` ? n.message : null;
  return e.status === 429 ? {
    ui_message: `操作过于频繁,请稍候 1 分钟后再试`,
    cooldown_ms: r === `device_code_subscribe` || r === `device_code_complete` ? 6e5 : 6e4
  } : {
    ui_message: i || `HTTP ${e.status}`,
    cooldown_ms: 0
  };
}

// ── VariableDeclaration · Auth_248_gl, Auth_248_l, Auth_248_vl, Auth_248_yl, Auth_248_bl
export var Auth_248_gl = 6e4,
  Auth_248_l = 200,
  Auth_248_vl = `fc_device_flow_top_level`,
  Auth_248_yl = !1,
  Auth_248_bl = `login`;

// ── FunctionDeclaration · Helper_251_Cl
function Helper_251_Cl() {
  try {
    let e = window.sessionStorage.getItem(Auth_248_vl);
    if (!e) return null;
    let t = JSON.parse(e);
    return !t || typeof t.session_id != `string` || t.session_id.length === 0 || typeof t.device_code != `string` || t.device_code.length === 0 || typeof t.client_secret != `string` || t.client_secret.length === 0 || typeof t.relay_server_url != `string` || t.relay_server_url.length === 0 ? null : {
      session_id: t.session_id,
      device_code: t.device_code,
      client_secret: t.client_secret,
      relay_server_url: t.relay_server_url
    };
  } catch {
    return null;
  }
}

// ── FunctionDeclaration · Helper_252_wl
export function Helper_252_wl() {
  try {
    window.sessionStorage.removeItem(Auth_248_vl);
  } catch {}
}

// ── FunctionDeclaration · Helper_253_Tl
export function Helper_253_Tl() {
  return Helper_251_Cl() !== null;
}

// ── FunctionDeclaration · Helper_254_El
export function Helper_254_El() {
  if (typeof window > `u`) return null;
  try {
    let e = new URLSearchParams(window.location.search).get(Auth_248_bl);
    return typeof e == `string` && e.length > 0 ? e : null;
  } catch {
    return null;
  }
}

// ── FunctionDeclaration · Helper_255_eu
function Helper_255_eu() {
  if (typeof window < `u` && window.history?.replaceState) try {
    let e = new URL(window.location.href);
    if (!e.searchParams.has(Auth_248_bl) && !e.searchParams.has(`code`)) return;
    e.searchParams.delete(Auth_248_bl), e.searchParams.delete(`code`), window.history.replaceState({}, ``, e.pathname + (e.search ? e.search : ``) + e.hash);
  } catch {}
}

// ── FunctionDeclaration · Helper_257_du
async function Helper_257_du() {
  let e = Date.now();
  if (e - Util_256_cu < Util_256_su) return;
  Set_Util_256_cu(e);
  let {
    device_code: t,
    client_secret: n
  } = useAuthStore.getState().device;
  if (!t || !n) return;
  let r = await ApiAuthDeviceComplete_();
  r === `authed` ? (await Helper_265_Su()) && function (e) {
    Util_256_uu && Util_256_uu(e);
  }({
    status: `completed`
  }) : r === `rejected` && Helper_258_fu();
}

// ── FunctionDeclaration · ApiAuthDeviceComplete_
async function ApiAuthDeviceComplete_() {
  let {
    device_code: e,
    client_secret: t
  } = useAuthStore.getState().device;
  if (!e || !t) return `rejected`;
  try {
    let n = await ApiFetch(`/api/auth/device/complete`, {
      method: `POST`,
      headers: {
        "Content-Type": `application/json`
      },
      body: JSON.stringify({
        device_code: e,
        client_secret: t
      })
    });
    if (n.status === 202) return `pending`;
    if (n.ok) return `authed`;
    if (n.status === 401 || n.status === 403) {
      let e = await n.json().catch(() => null);
      return Helper_263_bu(String(e?.code || `unauthorized`)), `rejected`;
    }
    return `pending`;
  } catch {
    return `pending`;
  }
}

// ── FunctionDeclaration · Helper_267_wu
async function Helper_267_wu(e = {}) {
  let t = typeof e.deadline_ms == `number` && e.deadline_ms > 0 ? e.deadline_ms : Auth_248_gl,
    n = useAuthStore.getState().device.device_code,
    r = Date.now() + t;
  for (; Date.now() < r;) {
    let t = await ApiAuthDeviceComplete_();
    if (t === `authed` && (await Helper_265_Su())) return;
    if (t === `rejected`) {
      e.silent || Helper_258_fu();
      return;
    }
    await Helper_266_Cu(Auth_248_l);
  }
  useAuthStore.getState().device.device_code === n && (e.silent || (Helper_263_bu(`sync_timeout`), Helper_258_fu()));
}

// ── VariableDeclaration · ApiAuthStatus_Tu, useAuthStore
export var ApiAuthStatus_Tu = 5e3,
  useAuthStore = CreateStore_((e, t) => ({
    login: {
      state: `unknown`
    },
    loading: !1,
    federation_enabled: !1,
    device: {
      status: `idle`
    },
    key_needs_reverify: !1,
    key_verify_status: `idle`,
    local_needs_reapply: !1,
    local_apply_status: `idle`,
    async LoadStatus(n = {}) {
      if (!t().loading || n.force) {
        e({
          loading: !0
        });
        try {
          let {
            login: t,
            federation_enabled: n
          } = await Helper_243_dl(await ApiFetch(`/api/auth/status`));
          e({
            login: t,
            federation_enabled: n,
            loading: !1
          });
        } catch (t) {
          e({
            login: {
              state: `error`,
              error: t instanceof Error ? t.message : `Failed to load status`
            },
            loading: !1
          });
        }
      }
    },
    async Logout() {
      e({
        loading: !0
      });
      try {
        let t = await ApiFetch(`/api/auth/logout`, {
          method: `POST`
        });
        if (!t.ok) {
          e({
            login: {
              state: `error`,
              error: `HTTP ${t.status}`
            },
            loading: !1
          });
          return;
        }
        useAuthGateStore.getState().MarkUnauthed_(), e({
          login: {
            state: `logged-out`
          },
          loading: !1,
          key_needs_reverify: !1,
          key_verify_status: `idle`,
          local_needs_reapply: !1,
          local_apply_status: `idle`
        });
      } catch (t) {
        e({
          login: {
            state: `error`,
            error: t instanceof Error ? t.message : `Failed to logout`
          },
          loading: !1
        });
      }
    },
    async StartDeviceLogin() {
      let t = Date.now();
      if (t < Util_256_ou) Util_259_pu === null && Helper_261_vu(Util_256_ou - t);else if (!(Util_259_mu === 0 && t - Util_256_au < Util_256_iu)) {
        Set_Util_256_au(t), e(e => ({
          device: {
            ...e.device,
            status: `started`
          }
        }));
        try {
          let t = await ApiFetch(`/api/auth/device/start`, {
              method: `POST`,
              ...(Helper_249_xl() ? {
                headers: {
                  "Content-Type": `application/json`
                },
                body: JSON.stringify({
                  delivery: `top`
                })
              } : {}),
              signal: AbortSignal.timeout(Util_256_ru)
            }),
            n = await t.json().catch(() => null);
          if (!t.ok || !n || !n.session_id || !n.device_code || !n.relay_server_url || typeof n.client_secret != `string` || n.client_secret.length === 0) {
            let e = Helper_247_hl(t, n);
            e.cooldown_ms > 0 ? (Set_Util_256_ou(Date.now() + e.cooldown_ms), Helper_261_vu(e.cooldown_ms)) : Helper_261_vu(Util_256_tu[Math.min(Util_259_mu, Util_256_tu.length - 1)]);
            return;
          }
          Helper_262_yu(), e({
            device: {
              status: `started`,
              session_id: n.session_id,
              device_code: n.device_code,
              client_secret: n.client_secret,
              relay_server_url: n.relay_server_url
            }
          });
        } catch {
          Helper_261_vu(Util_256_tu[Math.min(Util_259_mu, Util_256_tu.length - 1)]);
        }
      }
    },
    async SubmitFeishuCode(n) {
      let {
        session_id: r
      } = t().device;
      if (r) try {
        let t = await ApiFetch(`/api/auth/feishu/code`, {
          method: `POST`,
          headers: {
            "Content-Type": `application/json`
          },
          body: JSON.stringify({
            code: n,
            session_id: r
          })
        });
        if (t.ok) return;
        let i = t.status === 410 ? `session_expired` : `feishu_code_failed`;
        e(e => ({
          device: {
            ...e.device,
            status: `error`,
            rejection: i
          }
        }));
      } catch {
        e(e => ({
          device: {
            ...e.device,
            status: `error`,
            rejection: `feishu_code_forward_failed`
          }
        }));
      }
    },
    SubscribeDeviceFlow(n, r) {
      Util_256_lu !== null && (clearInterval(Util_256_lu), Set_Util_256_lu(null)), Set_Util_256_uu(null);
      let i = `${r.replace(/\/+$/, ``)}/v1/auth/relay/device/wait/${encodeURIComponent(n)}?client_type=browser`,
        a = new EventSource(i, {
          withCredentials: !0
        }),
        o = e => {
          u(e), l();
        };
      Set_Util_256_uu(o);
      let s = setInterval(() => {
        let e = useAuthStore.getState().device.status;
        (e === `pending` || e === `started`) && Helper_257_du();
      }, Util_256_su);
      Set_Util_256_lu(s);
      let c = !1;
      function l() {
        if (!c) {
          c = !0;
          try {
            a.close();
          } catch {}
          Util_256_lu === s && (clearInterval(Util_256_lu), Set_Util_256_lu(null)), Util_256_uu === o && Set_Util_256_uu(null);
        }
      }
      function u(n) {
        l();
        let r = t().device,
          i = Helper_246_ml(r.status, n.status);
        (i !== r.status || n.error !== void 0) && e({
          device: {
            ...r,
            status: i,
            error: n.error
          }
        });
      }
      let d = () => {
          let n = t().device,
            r = Helper_246_ml(n.status, `pending`);
          r !== n.status && e({
            device: {
              ...n,
              status: r
            }
          });
        },
        f = e => {
          u({
            status: `completed`
          }), Helper_267_wu();
        },
        p = () => u({
          status: `expired`
        }),
        m = () => u({
          status: `denied`
        }),
        h = e => {
          if (Helper_245_pl(t().device.status)) try {
            a.close();
          } catch {} else e.data && (l(), (async () => {
            if ((await ApiAuthDeviceComplete_()) === `authed`) {
              if (await Helper_265_Su()) {
                u({
                  status: `completed`
                });
                return;
              }
              Helper_267_wu();
            } else Helper_261_vu(Util_256_tu[Math.min(Util_259_mu, Util_256_tu.length - 1)]);
          })());
        };
      return a.addEventListener(`pending`, d), a.addEventListener(`complete`, f), a.addEventListener(`expired`, p), a.addEventListener(`denied`, m), a.addEventListener(`error`, h), () => {
        a.removeEventListener(`pending`, d), a.removeEventListener(`complete`, f), a.removeEventListener(`expired`, p), a.removeEventListener(`denied`, m), a.removeEventListener(`error`, h), l();
      };
    },
    BeginTopLevelAuthorize() {
      let {
        session_id: e,
        device_code: n,
        client_secret: r,
        relay_server_url: i
      } = t().device;
      if (!e || !n || !r || !i) return !1;
      {
        let t = {
          session_id: e,
          device_code: n,
          client_secret: r,
          relay_server_url: i
        };
        try {
          window.sessionStorage.setItem(Auth_248_vl, JSON.stringify(t));
        } catch {}
      }
      try {
        window.location.assign(Helper_242_ul(e));
      } catch {
        return Helper_252_wl(), !1;
      }
      return !0;
    },
    async ResumeTopLevelAuthorize(t = {}) {
      let n = t.single_probe === !0,
        r = Helper_251_Cl();
      if (!r) return Helper_255_eu(), !1;
      Auth_248_yl = !0;
      try {
        return e({
          device: {
            status: `pending`,
            ...r
          }
        }), await Helper_267_wu(n ? {
          deadline_ms: ApiAuthStatus_Tu,
          silent: !0
        } : {}), useAuthGateStore.getState().state === `authed` ? (e({
          device: {
            status: `completed`,
            ...r
          }
        }), Helper_252_wl(), !0) : n ? (Helper_252_wl(), e({
          device: {
            status: `idle`
          }
        }), !1) : (e({
          device: {
            status: `error`,
            rejection: Helper_254_El() === `err` ? new URLSearchParams(window.location.search).get(`code`) || `exchange_failed` : `sync_timeout`,
            ...r
          }
        }), Helper_252_wl(), !1);
      } finally {
        Auth_248_yl = !1, Helper_255_eu();
      }
    },
    ResetDeviceLogin() {
      e({
        device: {
          status: `idle`
        }
      }), Util_256_lu !== null && (clearInterval(Util_256_lu), Set_Util_256_lu(null)), Set_Util_256_uu(null);
    },
    SetDeviceStartPaused(e) {
      Set_Util_259_hu(e);
    },
    async VerifyKeyLogin(t) {
      e({
        key_verify_status: `verifying`
      });
      try {
        let n = await ApiFetch(`/api/auth/key/verify`, {
            method: `POST`,
            headers: {
              "Content-Type": `application/json`
            },
            body: JSON.stringify({
              key: t
            })
          }),
          r = await n.json().catch(() => null);
        if (n.ok && r?.ok === !0 && Array.isArray(r.models)) {
          useModelsStore.getState().SetModels(r.models, Date.now()), Helper_262_yu(), e({
            login: {
              state: `logged-in`,
              mode: `key`,
              key_alias: t.slice(-4),
              user_email: ``
            },
            key_needs_reverify: !1,
            key_verify_status: `idle`
          });
          return;
        }
        if (n.status === 401 && r?.code === `KEY_INVALID`) {
          e({
            key_verify_status: `invalid`
          });
          return;
        }
        if (n.status === 401 && r?.code === `LOCAL_TOKEN_REQUIRED`) {
          e({
            key_verify_status: `token_required`
          });
          return;
        }
        e({
          key_verify_status: `unreachable`
        });
      } catch {
        e({
          key_verify_status: `unreachable`
        });
      }
    },
    async ApplyLocalProviderLogin() {
      e({
        local_apply_status: `applying`
      });
      try {
        let t = await ApiFetch(`/api/auth/local/login`, {
            method: `POST`
          }),
          n = await t.json().catch(() => null);
        if (t.ok && n?.ok === !0 && Array.isArray(n.models)) {
          useModelsStore.getState().SetModels(n.models, Date.now()), Helper_262_yu(), useAuthGateStore.getState().Refresh(), e({
            login: {
              state: `logged-in`,
              mode: `local`,
              local_base_url: n.base_url,
              user_email: ``
            },
            local_needs_reapply: !1,
            local_apply_status: `idle`
          });
          return;
        }
        if (t.status === 401 && n?.code === `LOCAL_TOKEN_INVALID`) {
          e({
            local_apply_status: `invalid`
          });
          return;
        }
        if (t.status === 400 && (n?.code === `LOCAL_CONFIG_MISSING` || n?.code === `LOCAL_CONFIG_INVALID` || n?.code === `LOCAL_CONFIG_MISSING_BASE_URL`)) {
          e({
            local_apply_status: `missing`
          });
          return;
        }
        e({
          local_apply_status: `unreachable`
        });
      } catch {
        e({
          local_apply_status: `unreachable`
        });
      }
    }
  }));

// ── FunctionDeclaration · Helper_341_dm
export function Helper_341_dm(e) {
  return e.ok ? e.value.role === `owner` ? `owner` : `none` : e.status === 401 ? `stale` : `unreachable`;
}

// ── FunctionDeclaration · Helper_342_fm
export function Helper_342_fm(e, t, n) {
  if (t == null) return !1;
  if (e != null && e.agent === t) {
    if (e.state === `owner`) return !0;
    if (e.state === `none` || e.state === `stale`) return !1;
  }
  return n;
}

// ── FunctionDeclaration · LoginStatus_
function LoginStatus_(e) {
  switch (e.state) {
    case `logged-in`:
      return e.mode === `key` ? `已登录：业务 key ·${e.key_alias ?? ``}` : e.mode === `local` ? `已登录：本地 provider ·${e.local_base_url ?? ``}` : `已登录：${e.user_email}`;
    case `error`:
      return `登录状态异常：${e.error}`;
    case `logged-out`:
      return `未登录`;
    default:
      return `正在检查登录状态…`;
  }
}

// ── FunctionDeclaration · LoginFeishu_
function LoginFeishu_(e) {
  return e === `owner_email_mismatch` ? `账号不是本节点 owner` : e === `sync_timeout` ? `登录状态同步超时` : e === `login_unavailable` ? `登录服务暂时不可用` : e === `access_denied` ? `已取消授权` : e === `authorize_failed` ? `飞书授权未完成` : `登录被拒`;
}

// ── FunctionDeclaration · LoginFeishu_2
function LoginFeishu_2(e) {
  return e === `owner_email_mismatch` ? `该账号不是本节点 owner,请改用本节点 owner 账号登录。` : e === `sync_timeout` ? `服务端验证响应超时，请点击重新登录再试。` : e === `login_unavailable` ? `登录服务暂时不可用,请检查网络后点击重试。` : e === `access_denied` ? `你在飞书授权页点了拒绝,请点击重新登录再试。` : e === `authorize_failed` ? `飞书授权未完成,请重新发起登录。` : `登录校验失败,请重新发起登录。`;
}

// ── FunctionDeclaration · Input_
export function Input_({
  on_close: e
}) {
  let t = useAuthStore(e => e.login),
    n = useAuthStore(e => e.loading),
    r = useAuthStore(e => e.device),
    i = useAuthStore(e => e.LoadStatus),
    a = useAuthStore(e => e.StartDeviceLogin),
    o = useAuthStore(e => e.SubscribeDeviceFlow),
    s = useAuthStore(e => e.ResetDeviceLogin),
    c = useAuthStore(e => e.key_needs_reverify),
    l = useAuthStore(e => e.key_verify_status),
    d = useAuthStore(e => e.VerifyKeyLogin),
    f = useAuthStore(e => e.local_needs_reapply),
    p = useAuthStore(e => e.local_apply_status),
    m = useAuthStore(e => e.ApplyLocalProviderLogin),
    h = useAuthStore(e => e.SetDeviceStartPaused),
    g = useAuthStore(e => e.SubmitFeishuCode),
    _ = Icon_532Icon(),
    [v, y] = React.useState(useAuthGateStore.getState().auth_mode === `local` ? `local` : `sso`),
    [b, x] = React.useState(Helper_534_g3);
  React.useEffect(() => {
    let e = !1;
    return (async () => {
      try {
        let t = await ApiFetch(`/api/auth/status`);
        if (!t.ok) return;
        let n = Helper_533_h3(await t.json());
        if (e || n === null) return;
        Set_Util_535_v3(n === `portal`), Set_Util_535_3(!0), x(n);
      } catch {}
    })(), () => {
      e = !0;
    };
  }, []);
  let S = useAuthStore(e => e.BeginTopLevelAuthorize),
    C = useAuthStore(e => e.ResumeTopLevelAuthorize),
    [w, T] = React.useState(``),
    [E, D] = React.useState(!1),
    [O, k] = React.useState(!1),
    A = React.useRef(null),
    [j, M] = React.useState(null),
    N = React.useRef(Helper_241_ll()),
    [P, ee] = React.useState(`idle`),
    [F, te] = React.useState(void 0),
    [ne, re] = React.useState(!0),
    ie = N.current === `A` && P !== `failed` ? `A` : `B`,
    ae = Helper_250_Sl(ie, Helper_249_xl()),
    oe = React.useRef(null);
  React.useEffect(() => {
    i();
  }, [i]), React.useEffect(() => {
    Helper_254_El() !== null && C();
  }, [C]), React.useEffect(() => {
    j === null && t.state !== `unknown` && M(t.state === `logged-in`);
  }, [t.state, j]), React.useEffect(() => {
    h(v !== `sso`);
  }, [v, h]), React.useEffect(() => {
    if (t.state !== `logged-in` && t.state !== `error` && (j !== !0 || r.status !== `idle`)) {
      if (r.status === `idle`) {
        if (v !== `sso`) return;
        a().catch(() => {});
      } else (r.status === `completed` || r.status === `expired` || r.status === `denied` || r.status === `error`) && k(!1);
    }
  }, [t.state, r.status, j, v, a]), React.useEffect(() => {
    if (r.device_code && r.relay_server_url && (r.status === `started` || r.status === `pending`) && !A.current) return k(!0), A.current = o(r.device_code, r.relay_server_url), () => {
      A.current &&= (A.current(), null);
    };
  }, [r.device_code, r.relay_server_url, o]);
  let se = t.state === `logged-in`,
    ce = b === `standalone`;
  React.useEffect(() => {
    if (N.current !== `A` || se || v !== `sso` || !r.session_id || r.status !== `started` && r.status !== `pending` || P !== `idle`) return;
    let e = typeof window < `u` ? window.h5sdk : void 0,
      t = typeof window < `u` ? window.tt : void 0;
    if (!e || !t || typeof t.requestAuthCode != `function`) {
      ee(`failed`);
      return;
    }
    ee(`requesting`), oe.current = setTimeout(() => {
      console.warn(`[feishu-login] channel A timed out after ${Util_535_y3}ms (dialog)`), ee(`failed`);
    }, Util_535_y3);
    let n = () => {
      try {
        t.requestAuthCode({
          appId: FeishuAppId_,
          success: e => {
            let t = e && typeof e.code == `string` ? e.code : ``;
            oe.current &&= (clearTimeout(oe.current), null), t ? (g(t), ee(`done`)) : ee(`failed`);
          },
          fail: e => {
            oe.current &&= (clearTimeout(oe.current), null), console.warn(`[feishu-login] channel A requestAuthCode failed (dialog):`, e?.err), ee(`failed`);
          }
        });
      } catch {
        oe.current &&= (clearTimeout(oe.current), null), ee(`failed`);
      }
    };
    try {
      e.ready(n);
    } catch {
      oe.current &&= (clearTimeout(oe.current), null), ee(`failed`);
    }
    return () => {
      oe.current &&= (clearTimeout(oe.current), null);
    };
  }, [N, se, v, r.session_id, r.status, g]);
  let le = React.useRef(null);
  React.useEffect(() => {
    let e = le.current;
    le.current = r.session_id ?? null, e !== (r.session_id ?? null) && P !== `idle` && ee(`idle`);
  }, [r.session_id]), React.useEffect(() => {
    let e = e => {
      let t = e.data;
      if (!t || typeof t != `object` || t.source !== `feishu-login` || t.state !== r.session_id) return;
      if (t.ok === !0) {
        re(!1);
        return;
      }
      let n = typeof t.code == `string` ? t.code : `feishu_callback_refused`;
      te(n), re(!1);
    };
    return window.addEventListener(`message`, e), () => window.removeEventListener(`message`, e);
  }, [N, r.session_id]), React.useEffect(() => {
    if (t.state !== `logged-in` || j === null || j) return;
    Helper_271_nd({
      force: !0
    }).catch(() => {});
    let n = window.setTimeout(() => e(), Util_535_b3);
    return () => window.clearTimeout(n);
  }, [t.state, j, e]), React.useEffect(() => () => {
    A.current &&= (A.current(), null), oe.current &&= (clearTimeout(oe.current), null), s();
  }, [s]);
  let ue = !!r.session_id;
  return React.createElement(`div`, {
    style: _ ? {
      ...GearAvatarInitial_W.overlay,
      ...GearAvatarInitial_w3.overlay
    } : GearAvatarInitial_W.overlay,
    onClick: e
  }, React.createElement(`div`, {
    style: _ ? {
      ...GearAvatarInitial_W.dialog,
      ...GearAvatarInitial_w3.dialog
    } : GearAvatarInitial_W.dialog,
    onClick: e => e.stopPropagation()
  }, React.createElement(`div`, {
    style: GearAvatarInitial_W.dialog_header
  }, React.createElement(`span`, {
    style: GearAvatarInitial_W.title
  }, (useAuthGateStore.getState().auth_mode === `local` ? `本地配置` : `Relay 登录`)), React.createElement(`button`, {
    style: GearAvatarInitial_W.close_btn,
    onClick: e
  }, `✕`)), React.createElement(`div`, {
    style: _ ? {
      ...GearAvatarInitial_W.body,
      ...GearAvatarInitial_w3.body
    } : GearAvatarInitial_W.body
  }, React.createElement(`div`, {
    style: GearAvatarInitial_W.status
  }, LoginStatus_(t)), (!se || useAuthGateStore.getState().auth_mode === `local`) && React.createElement(`div`, {
    style: _ ? {
      ...GearAvatarInitial_W.tab_bar,
      ...GearAvatarInitial_w3.tab_bar
    } : GearAvatarInitial_W.tab_bar
  }, React.createElement(`button`, {
    style: v === `sso` ? GearAvatarInitial_W.tab_btn_active : GearAvatarInitial_W.tab_btn,
    className: `sessionDae-btn`,
    onClick: () => y(`sso`)
  }, `SSO 登录`), (ce || useAuthGateStore.getState().auth_mode === `local`) ? React.createElement(`button`, {
    style: v === `key` ? GearAvatarInitial_W.tab_btn_active : GearAvatarInitial_W.tab_btn,
    className: `sessionDae-btn`,
    onClick: () => y(`key`)
  }, `业务 key 登录`) : null, ce ? React.createElement(`button`, {
    style: v === `local` ? GearAvatarInitial_W.tab_btn_active : GearAvatarInitial_W.tab_btn,
    className: `sessionDae-btn`,
    onClick: () => y(`local`)
  }, `本地 provider 登录`) : null), !se && v === `sso` && React.createElement(`div`, {
    style: GearAvatarInitial_W.hint_box
  }, r.status === `error` ? [React.createElement(`div`, {
    style: GearAvatarInitial_W.label,
    key: `l`
  }, LoginFeishu_(r.rejection)), React.createElement(`div`, {
    style: GearAvatarInitial_W.hint,
    key: `e`
  }, LoginFeishu_2(r.rejection)), React.createElement(`button`, {
    style: {
      ...GearAvatarInitial_W.secondary_btn,
      alignSelf: `flex-start`
    },
    className: `sessionDae-btn`,
    key: `r`,
    onClick: () => {
      s(), a();
    }
  }, `重新登录`)] : r.status === `expired` || r.status === `denied` ? [React.createElement(`div`, {
    style: GearAvatarInitial_W.label,
    key: `l`
  }, r.status === `denied` ? `已拒绝授权` : `登录已过期`), React.createElement(`div`, {
    style: GearAvatarInitial_W.hint,
    key: `h`
  }, `请重新发起登录。`), React.createElement(`button`, {
    style: {
      ...GearAvatarInitial_W.secondary_btn,
      alignSelf: `flex-start`
    },
    className: `sessionDae-btn`,
    key: `r`,
    onClick: () => s()
  }, `重新登录`)] : r.status === `completed` ? [React.createElement(`div`, {
    style: GearAvatarInitial_W.label,
    key: `l`
  }, `登录成功`), React.createElement(`div`, {
    style: GearAvatarInitial_W.hint,
    key: `h`
  }, `正在同步登录状态,请稍候…`)] : j === !0 && r.status === `idle` ? [React.createElement(`div`, {
    style: GearAvatarInitial_W.label,
    key: `l`
  }, `已退出登录`), React.createElement(`div`, {
    style: GearAvatarInitial_W.hint,
    key: `h`
  }, `点击下方按钮重新登录,或关闭对话框。`), React.createElement(`button`, {
    style: {
      ...GearAvatarInitial_W.secondary_btn,
      alignSelf: `flex-start`
    },
    className: `sessionDae-btn`,
    key: `r`,
    onClick: () => void a()
  }, `重新登录`)] : ue && r.session_id ? ie === `A` ? [React.createElement(`div`, {
    style: GearAvatarInitial_W.label,
    key: `l`
  }, `飞书免登中…`), React.createElement(`div`, {
    style: GearAvatarInitial_W.hint,
    key: `h`
  }, `正在通过飞书客户端获取授权,无需操作。`), React.createElement(`div`, {
    style: GearAvatarInitial_W.hint,
    key: `poll`
  }, O ? `等待授权中…` : `正在获取授权码…`)] : [React.createElement(`div`, {
    style: GearAvatarInitial_W.label,
    key: `l`
  }, `飞书授权`), N.current === `A` ? React.createElement(`div`, {
    style: GearAvatarInitial_W.hint,
    key: `fb`
  }, `飞书免登未成功,已切换到网页授权(扫码或点击允许)。`) : null, React.createElement(`div`, {
    style: GearAvatarInitial_W.hint,
    key: `h`
  }, `在授权页点击允许后自动返回,无需其他操作。`), F ? [React.createElement(`div`, {
    style: GearAvatarInitial_W.label,
    key: `rl`
  }, LoginFeishu_(F)), React.createElement(`div`, {
    style: GearAvatarInitial_W.hint,
    key: `rh`
  }, LoginFeishu_2(F))] : ae ? [React.createElement(`div`, {
    style: GearAvatarInitial_W.hint,
    key: `tl`
  }, `当前浏览器需在独立页面完成飞书授权，完成后会自动返回。`), React.createElement(`button`, {
    style: {
      ...GearAvatarInitial_W.secondary_btn,
      alignSelf: `flex-start`
    },
    className: `sessionDae-btn`,
    key: `tlb`,
    onClick: () => {
      S() || (s(), a());
    }
  }, `去飞书授权`)] : ne ? [React.createElement(`iframe`, {
    src: Helper_242_ul(r.session_id),
    style: GearAvatarInitial_W.feishu_iframe,
    key: `iframe`,
    title: `飞书授权`
  })] : [React.createElement(`div`, {
    style: GearAvatarInitial_W.hint,
    key: `sync`
  }, `授权完成,正在同步登录状态…`)], React.createElement(`div`, {
    style: GearAvatarInitial_W.hint,
    key: `poll`
  }, O ? `等待授权中…` : `正在加载授权页…`)] : [React.createElement(`div`, {
    style: GearAvatarInitial_W.hint,
    key: `phl`
  }, `正在准备飞书登录…`)]), !se && ce && v === `key` && React.createElement(`div`, {
    style: GearAvatarInitial_W.hint_box
  }, [React.createElement(`div`, {
    style: GearAvatarInitial_W.hint,
    key: `kh`
  }, `没有 canon 账号?输入业务 key 直接用`), React.createElement(`div`, {
    style: GearAvatarInitial_W.key_row,
    key: `kr`
  }, React.createElement(`input`, {
    type: E ? `text` : `password`,
    value: w,
    onChange: e => T(e.target.value),
    style: GearAvatarInitial_W.key_input
  }), React.createElement(`button`, {
    style: GearAvatarInitial_W.show_key_btn,
    className: `sessionDae-btn`,
    onClick: () => D(!E)
  }, E ? `隐藏` : `显示`)), React.createElement(`button`, {
    style: {
      ...GearAvatarInitial_W.secondary_btn,
      alignSelf: `flex-start`
    },
    className: `sessionDae-btn`,
    key: `verify`,
    disabled: l === `verifying`,
    onClick: () => void d(w)
  }, `验证并登录`), l !== `idle` && React.createElement(`div`, {
    style: GearAvatarInitial_W.hint,
    key: `ks`
  }, l === `verifying` ? `验证中…` : l === `invalid` ? `key 无效` : l === `token_required` ? `该实例属于其他账号,需要实例 token 才能更换 key` : `网关不可达`), c && React.createElement(`div`, {
    style: GearAvatarInitial_W.hint,
    key: `rev`
  }, `key 已失效,请重新验证`)]), (!se || useAuthGateStore.getState().auth_mode === `local`) && (ce || useAuthGateStore.getState().auth_mode === `local`) && v === `local` && React.createElement(`div`, {
    style: GearAvatarInitial_W.hint_box
  }, [React.createElement(`div`, {
    style: GearAvatarInitial_W.hint,
    key: `lh`
  }, `读取本机自有配置 .sedae-config.yaml 的 provider 配置,不经 relay/canon`), React.createElement(`button`, {
    style: {
      ...GearAvatarInitial_W.secondary_btn,
      alignSelf: `flex-start`
    },
    className: `sessionDae-btn`,
    key: `apply`,
    disabled: p === `applying`,
    onClick: () => void m()
  }, `应用并登录`), p !== `idle` && React.createElement(`div`, {
    style: GearAvatarInitial_W.hint,
    key: `ls`
  }, p === `applying` ? `应用中…` : p === `missing` ? `未检测到本地配置` : p === `invalid` ? `本地配置无效` : `网关不可达`), f && React.createElement(`div`, {
    style: GearAvatarInitial_W.hint,
    key: `lra`
  }, `本地配置已失效,请重新应用`)]), React.createElement(`div`, {
    style: GearAvatarInitial_W.actions
  }, React.createElement(`button`, {
    style: GearAvatarInitial_W.secondary_btn,
    className: `sessionDae-btn`,
    onClick: () => {
      k(!0), i().finally(() => k(!1));
    },
    disabled: n || O
  }, O ? `检查中…` : `刷新状态`), React.createElement(`button`, {
    style: GearAvatarInitial_W.secondary_btn,
    className: `sessionDae-btn`,
    onClick: e
  }, `关闭`)))));
}

// ── VariableDeclaration · GearAvatarInitial_W, GearAvatarInitial_w3, GearAvatarInitial_T3, GearAvatarInitial_E3, GearAvatarInitial_e6, GearAvatarInitial_t6, GearAvatarInitial_n6
export var GearAvatarInitial_W = {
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
      width: 420,
      maxWidth: `90vw`,
      overflow: `hidden`,
      boxShadow: `0 4px 24px rgba(var(--sessionDae-overlay-rgb), 0.12)`
    },
    dialog_header: {
      padding: `16px 20px`,
      display: `flex`,
      justifyContent: `space-between`,
      alignItems: `center`,
      color: DESIGN_TOKENS.ink
    },
    title: {
      fontSize: 16,
      fontWeight: 600
    },
    close_btn: {
      background: `none`,
      border: `none`,
      color: DESIGN_TOKENS.ink_muted_48,
      cursor: `pointer`,
      fontSize: 18
    },
    body: {
      padding: 20,
      display: `flex`,
      flexDirection: `column`,
      gap: 14
    },
    status: {
      color: DESIGN_TOKENS.ink,
      fontSize: 14,
      padding: `10px 12px`,
      background: DESIGN_TOKENS.canvas_parchment,
      borderRadius: 8
    },
    hint: {
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 12,
      lineHeight: 1.6
    },
    hint_box: {
      display: `flex`,
      flexDirection: `column`,
      gap: 8,
      padding: `12px`,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 8
    },
    label: {
      color: DESIGN_TOKENS.ink,
      fontSize: 13,
      fontWeight: 600
    },
    link: {
      color: DESIGN_TOKENS.primary,
      fontSize: 12,
      fontFamily: `'SF Mono', ui-monospace, monospace`,
      wordBreak: `break-all`,
      overflowWrap: `anywhere`,
      textDecoration: `underline`,
      alignSelf: `center`,
      padding: `8px 10px`,
      background: DESIGN_TOKENS.canvas_parchment,
      borderRadius: 6,
      maxWidth: `100%`
    },
    feishu_iframe: {
      width: `100%`,
      height: 440,
      border: `none`,
      borderRadius: 8,
      background: DESIGN_TOKENS.surface_pearl
    },
    actions: {
      display: `flex`,
      justifyContent: `flex-end`,
      gap: 8
    },
    secondary_btn: {
      padding: `8px 14px`,
      background: DESIGN_TOKENS.canvas_parchment,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 9999,
      color: DESIGN_TOKENS.ink,
      fontSize: 13,
      cursor: `pointer`
    },
    tab_bar: {
      display: `flex`,
      gap: 8
    },
    tab_btn: {
      padding: `8px 14px`,
      background: DESIGN_TOKENS.canvas_parchment,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 9999,
      color: DESIGN_TOKENS.ink,
      fontSize: 13,
      cursor: `pointer`
    },
    tab_btn_active: {
      padding: `8px 14px`,
      background: DESIGN_TOKENS.primary,
      border: `1px solid ${DESIGN_TOKENS.primary}`,
      borderRadius: 9999,
      color: DESIGN_TOKENS.on_primary,
      fontSize: 13,
      cursor: `pointer`
    },
    key_row: {
      display: `flex`,
      gap: 8,
      alignItems: `center`
    },
    key_input: {
      flex: 1,
      minWidth: 0,
      padding: `8px 10px`,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 8,
      fontSize: 13,
      fontFamily: `'SF Mono', ui-monospace, monospace`
    },
    show_key_btn: {
      padding: `8px 12px`,
      background: DESIGN_TOKENS.canvas_parchment,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 9999,
      color: DESIGN_TOKENS.ink,
      fontSize: 12,
      cursor: `pointer`,
      flexShrink: 0
    }
  },
  GearAvatarInitial_w3 = {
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
      display: `flex`,
      flexDirection: `column`
    },
    body: {
      flex: 1,
      minHeight: 0,
      overflowY: `auto`
    },
    tab_bar: {
      flexWrap: `wrap`
    }
  },
  GearAvatarInitial_T3 = DESIGN_TOKENS.avatar_ring,
  GearAvatarInitial_E3 = DESIGN_TOKENS.badge_border,
  GearAvatarInitial_e6 = DESIGN_TOKENS.badge_icon,
  GearAvatarInitial_t6 = `M19.14,12.94c0.04-0.3,0.06-0.61,0.06-0.94c0-0.32-0.02-0.64-0.07-0.94l2.03-1.58c0.18-0.14,0.23-0.41,0.12-0.61l-1.92-3.32c-0.12-0.22-0.37-0.29-0.59-0.22l-2.39,0.96c-0.5-0.38-1.03-0.7-1.62-0.94L14.4,2.81c-0.04-0.24-0.24-0.41-0.48-0.41h-3.84c-0.24,0-0.43,0.17-0.47,0.41L9.25,5.35C8.66,5.59,8.12,5.92,7.63,6.29L5.24,5.33c-0.22-0.08-0.47,0-0.59,0.22L2.74,8.87C2.62,9.08,2.66,9.34,2.86,9.48l2.03,1.58C4.84,11.36,4.8,11.69,4.8,12s0.02,0.64,0.07,0.94l-2.03,1.58c-0.18,0.14-0.23,0.41-0.12,0.61l1.92,3.32c0.12,0.22,0.37,0.29,0.59,0.22l2.39-0.96c0.5,0.38,1.03,0.7,1.62,0.94l0.36,2.54c0.05,0.24,0.24,0.41,0.48,0.41h3.84c0.24,0,0.44-0.17,0.47-0.41l0.36-2.54c0.59-0.24,1.13-0.56,1.62-0.94l2.39,0.96c0.22,0.08,0.47,0,0.59-0.22l1.92-3.32c0.12-0.22,0.07-0.47-0.12-0.61L19.14,12.94z M12,15.6c-1.98,0-3.6-1.62-3.6-3.6s1.62-3.6,3.6-3.6s3.6,1.62,3.6,3.6S13.98,15.6,12,15.6z`,
  GearAvatarInitial_n6 = `
.sessionDae-gear-avatar-img,
.sessionDae-gear-avatar-initial,
.sessionDae-gear-avatar-person {
  box-shadow: 0 0 0 1px ${GearAvatarInitial_T3};
  transition: box-shadow 0.15s ease;
}
.sessionDae-gear-avatar-btn:hover .sessionDae-gear-avatar-img,
.sessionDae-gear-avatar-btn:hover .sessionDae-gear-avatar-initial,
.sessionDae-gear-avatar-btn:hover .sessionDae-gear-avatar-person { box-shadow: 0 0 0 1.5px ${DESIGN_TOKENS.primary}; }
.sessionDae-gear-badge {
  background: ${DESIGN_TOKENS.surface_pearl};
  border: 1px solid ${GearAvatarInitial_E3};
  color: ${GearAvatarInitial_e6};
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}
.sessionDae-gear-avatar-btn:hover .sessionDae-gear-badge {
  background: ${DESIGN_TOKENS.primary};
  border-color: ${DESIGN_TOKENS.primary};
  color: ${DESIGN_TOKENS.on_primary};
}
.sessionDae-gear-avatar-btn:focus-visible {
  outline: 2px solid ${DESIGN_TOKENS.primary};
  outline-offset: 2px;
}
`;

// ── FunctionDeclaration · Helper_541_i6
function Helper_541_i6(e) {
  return e.state === `logged-in` && (e.user_name || e.user_email || `?`).trim().slice(0, 1).toUpperCase() || `?`;
}

// ── FunctionDeclaration · WithLogin_
export function WithLogin_({
  login: e,
  size: t
}) {
  let [n, r] = React.useState(!1),
    i = e.state === `logged-in`,
    a = i && !n && !!e.user_avatar_url && e.user_avatar_url.length > 0,
    o = function (e) {
      return Math.round(e * 2 / 3);
    }(t);
  return React.createElement(`div`, {
    style: {
      ...Feedback_546_l6.unit_root,
      width: t,
      height: t
    }
  }, React.createElement(GearRingIcon, {
    key: `ring`,
    size: t
  }), React.createElement(`div`, {
    key: `avatar`,
    style: Feedback_546_l6.avatar_layer,
    "aria-hidden": `true`
  }, a ? React.createElement(`img`, {
    key: `img`,
    style: {
      ...Feedback_546_l6.avatar_img,
      width: o,
      height: o
    },
    src: e.user_avatar_url,
    alt: ``,
    onError: () => r(!0)
  }) : i ? React.createElement(`span`, {
    key: `init`,
    style: {
      ...Feedback_546_l6.initial,
      width: o,
      height: o,
      fontSize: Math.round(o * .55)
    }
  }, Helper_541_i6(e)) : null));
}

// ── FunctionDeclaration · GearAvatarInitial_
export function GearAvatarInitial_({
  login: e,
  on_click: t
}) {
  let [n, r] = React.useState(!1),
    i = e.state === `logged-in`,
    a = i ? e.user_avatar_url : void 0,
    o = i && !n && !!a && a.length > 0,
    s = i ? `设置（${e.user_name || e.user_email || ``}）` : `登录 Canon`,
    c = o ? React.createElement(`img`, {
      key: `avatar`,
      className: `sessionDae-gear-avatar-img`,
      style: Feedback_546_l6.button_avatar_img,
      src: a,
      alt: ``,
      onError: () => r(!0)
    }) : i ? React.createElement(`span`, {
      key: `initial`,
      className: `sessionDae-gear-avatar-initial`,
      style: Feedback_546_l6.button_initial
    }, Helper_541_i6(e)) : React.createElement(`span`, {
      key: `person`,
      className: `sessionDae-gear-avatar-person`,
      style: Feedback_546_l6.person
    }, React.createElement(Icon_543Icon));
  return React.createElement(React.Fragment, null, React.createElement(`style`, null, GearAvatarInitial_n6), React.createElement(`button`, {
    style: Feedback_546_l6.button,
    className: `sessionDae-btn sessionDae-gear-avatar-btn`,
    onClick: t,
    title: s,
    "aria-label": s
  }, c, React.createElement(`span`, {
    key: `badge`,
    className: `sessionDae-gear-badge`,
    style: Feedback_546_l6.badge,
    "aria-hidden": `true`
  }, React.createElement(Icon_542Icon))));
}
