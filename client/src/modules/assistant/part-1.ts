// sessionDae/client/src/modules/assistant/part-1.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：assistant — 智能伙伴（Standby）：代理面板、记忆、日程、审批、请求、通知、配对与桌面宠物。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { PurpleRgb_J } from "../shared/part-6.ts";
import { Assistant_659_C7 } from "./part-4.ts";
import { Helper_341_dm, Helper_342_fm, useAuthGateStore } from "../auth/part-1.ts";
import { Helper_656_h7, ModelSelect_ } from "../composer/part-1.ts";
import { Helper_235_nl } from "../i18n/part-1.ts";
import { CompanionGoldRgbView, Icon, OverlayRgbView, WithShownView } from "../icons/part-1.ts";
import { ApiFetch, GetCurrentNodeId_, RefreshNode } from "../nodes/part-1.ts";
import { Input_a9 } from "../settings/part-1.ts";
import { Helper_300_sf, Helper_316_ep, Helper_322_up, Helper_328_gp, Helper_331_bp, Helper_340_um, Helper_343_pm, Helper_344_mm, Helper_346_gm, StandbyNoticesSeen_4, Util_347_m } from "../shared/part-1.ts";
import { Helper_517_E4, Helper_518_e3, Helper_624_s5, Helper_654_p7, WithMainModel_ } from "../shared/part-2.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { CreateStore_, Teams_681_lS, useModelsStore, useSessionStore } from "../store/part-1.ts";

// ── VariableDeclaration · Assistant_132_pi
var Assistant_132_pi = new Set([`KEY_INVALID`, `LOCAL_TOKEN_INVALID`, `STANDBY_OWNER_TOKEN_INVALID`]);

// ── FunctionDeclaration · Helper_133_mi
export function Helper_133_mi(e) {
  if (typeof e != `object` || !e) return !1;
  let {
    code: t,
    error: n
  } = e;
  if (typeof t == `string` && Assistant_132_pi.has(t)) return !0;
  if (typeof n == `object` && n) {
    let e = n.code;
    if (typeof e == `string` && Assistant_132_pi.has(e)) return !0;
  }
  return !1;
}

// ── VariableDeclaration · StandbyNotify_rf, StandbyNotify_af
var StandbyNotify_rf = `sessionDae-standby-notify`,
  StandbyNotify_af = {
    needs_you: !1,
    failures: !1
  };

// ── FunctionDeclaration · Helper_299_of
export function Helper_299_of() {
  try {
    let e = globalThis.localStorage?.getItem(StandbyNotify_rf);
    if (e == null) return {
      ...StandbyNotify_af
    };
    let t = JSON.parse(e);
    return {
      needs_you: t?.needs_you === !0,
      failures: t?.failures === !0
    };
  } catch {
    return {
      ...StandbyNotify_af
    };
  }
}

// ── FunctionDeclaration · Helper_304_mf
export function Helper_304_mf() {
  let e = Helper_299_of();
  return {
    current: () => e,
    set: (t, n) => (e = {
      ...e,
      [t]: n
    }, function (e) {
      try {
        globalThis.localStorage?.setItem(StandbyNotify_rf, JSON.stringify({
          needs_you: e.needs_you === !0,
          failures: e.failures === !0
        }));
      } catch {}
    }(e), e)
  };
}

// ── VariableDeclaration · StandbyMemorySeen_
export function StandbyMemorySeen_(e) {
  return `sessionDae-standby-memory-seen:${e}`;
}

// ── FunctionDeclaration · StandbyNoticesSeen_5
// 选择面板当前显示的智能伙伴：当前选中 → 上次记住的（localStorage）→ 已配对的第一个 → 第一个。
export function StandbyNoticesSeen_5(e, t) {
  let n = null;
  try {
    n = globalThis.localStorage?.getItem(StandbyAgent) ?? null;
  } catch {}
  return Helper_322_up(e.map(e => e.name), {
    current: t,
    remembered: n,
    paired: e => Helper_312_Cf(e) != null
  });
}

// ── FunctionDeclaration · Helper_306_gf
export function Helper_306_gf(e) {
  if (e == null) return null;
  try {
    return globalThis.localStorage?.getItem(StandbyMemorySeen_(e)) ?? null;
  } catch {
    return null;
  }
}

// ── FunctionDeclaration · Standby_
export function Standby_(e, t, n) {
  if (t == null) return 0;
  let r = 0;
  for (let i of e.slice(0, 3)) try {
    let e = t(i.title, i.detail, `sessionDae-standby:${i.key}`);
    e.onclick = () => {
      try {
        globalThis.focus?.();
      } catch {}
      n(i.request_id ?? null), e.close();
    }, r += 1;
  } catch {}
  return r;
}

// ── VariableDeclaration · StandbyOwnerToken_
function StandbyOwnerToken_(e) {
  return `sessionDae-standby-owner-token:${GetCurrentNodeId_() ?? `local`}:${e}`;
}

// ── VariableDeclaration · StandbyOwnerToken_xf
var StandbyOwnerToken_xf = `x-standby-owner-token`;

// ── FunctionDeclaration · Helper_312_Cf
export function Helper_312_Cf(e) {
  try {
    let t = globalThis.localStorage?.getItem(StandbyOwnerToken_(e));
    return t != null && t !== `` ? t : null;
  } catch {
    return null;
  }
}

// ── FunctionDeclaration · Helper_313_wf
function Helper_313_wf(e, t) {
  try {
    return globalThis.localStorage?.setItem(StandbyOwnerToken_(e), t.trim()), !0;
  } catch {
    return !1;
  }
}

// ── VariableDeclaration · Assistant_314_Tf
var Assistant_314_Tf = /(?:^#|&)standby-pair=([a-z0-9][a-z0-9._-]{0,63}):([A-Za-z0-9_-]{16,512})(?:&|$)/;

// ── FunctionDeclaration · Helper_315_Ef
function Helper_315_Ef(e) {
  if (typeof e != `string` || e === ``) return null;
  let t = e;
  try {
    t = decodeURIComponent(e);
  } catch {
    return null;
  }
  let n = Assistant_314_Tf.exec(t);
  return n == null ? null : {
    agent: n[1],
    token: n[2]
  };
}

// ── FunctionDeclaration · Helper_317_tp
function Helper_317_tp(e) {
  return Helper_316_ep(e, `standby-pair`);
}

// ── VariableDeclaration · Helper_318_np
function Helper_318_np(e) {
  return `/api/standby/${encodeURIComponent(e)}`;
}

// ── VariableDeclaration · Assistant_318_rp, Assistant_318_ip
var Assistant_318_rp = 3e4,
  Assistant_318_ip = 12e4;

// ── FunctionDeclaration · Helper_319_ap
async function Helper_319_ap(e, t) {
  try {
    let n = t?.signal ?? AbortSignal.timeout(t?.method === `POST` ? Assistant_318_ip : Assistant_318_rp),
      r = await ApiFetch(e, t == null ? {
        signal: n
      } : {
        ...t,
        signal: n
      }),
      i = null;
    try {
      i = await r.json();
    } catch {
      i = null;
    }
    if (!r.ok) {
      let e = i?.error,
        t = i?.code;
      return {
        ok: !1,
        status: r.status,
        error: typeof e == `string` ? e : `HTTP ${r.status}`,
        ...(typeof t == `string` ? {
          code: t
        } : {})
      };
    }
    return typeof i != `object` || !i ? {
      ok: !1,
      status: r.status,
      error: `HTTP ${r.status}：响应不是 JSON`
    } : {
      ok: !0,
      value: i
    };
  } catch (e) {
    return {
      ok: !1,
      status: 0,
      error: e instanceof Error ? e.message : String(e)
    };
  }
}

// ── FunctionDeclaration · Helper_320_op
function Helper_320_op(e, t, n) {
  let r = {
      "Content-Type": `application/json`
    },
    i = Helper_312_Cf(e);
  return i != null && (r[StandbyOwnerToken_xf] = i), Helper_319_ap(t, {
    method: `POST`,
    headers: r,
    body: JSON.stringify(n)
  });
}

// ── VariableDeclaration · ApiAssistantSetting_
function ApiAssistantSetting_(e) {
  return {
    method: `POST`,
    headers: {
      "Content-Type": `application/json`
    },
    body: JSON.stringify(e)
  };
}

// ── VariableDeclaration · ApiAssistantSetting_cp, ApiAssistantSetting_lp
export var ApiAssistantSetting_cp = {
    Get: () => Helper_319_ap(`/api/assistant-setting`),
    Set: e => Helper_319_ap(`/api/assistant-setting`, ApiAssistantSetting_({
      enabled: e
    })),
    Restart: () => Helper_319_ap(`/api/restart`, {
      method: `POST`
    })
  },
  ApiAssistantSetting_lp = {
    CreateAgent: e => Helper_319_ap(`/api/standby`, ApiAssistantSetting_(e)),
    WhoAmI: (e, t = Helper_312_Cf(e)) => Helper_319_ap(`${Helper_318_np(e)}/whoami`, t == null ? void 0 : {
      headers: {
        [StandbyOwnerToken_xf]: t
      }
    }),
    AutoPair: e => Helper_319_ap(`${Helper_318_np(e)}/auto-pair`, {
      method: `POST`,
      headers: {
        "Content-Type": `application/json`
      },
      body: `{}`
    }),
    Agents: () => Helper_319_ap(`/api/standby`),
    Requests: e => Helper_319_ap(`${Helper_318_np(e)}/requests`),
    Request: (e, t) => Helper_319_ap(`${Helper_318_np(e)}/requests/${encodeURIComponent(t)}`),
    Approvals: e => Helper_319_ap(`${Helper_318_np(e)}/approvals`),
    Notices: (e, t = 30) => Helper_319_ap(`${Helper_318_np(e)}/notices?limit=${t}`),
    Submit: (e, t) => {
      let n = t.trim().split(`
`)[0]?.trim() ?? ``,
        r = n.length > 80 ? `${n.slice(0, 79)}…` : n;
      return Helper_320_op(e, `${Helper_318_np(e)}/requests`, {
        title: r,
        text: t,
        source: `web`
      });
    },
    Message: (e, t, n) => Helper_320_op(e, `${Helper_318_np(e)}/requests/${encodeURIComponent(t)}/messages`, {
      text: n
    }),
    Withdraw: (e, t) => Helper_320_op(e, `${Helper_318_np(e)}/requests/${encodeURIComponent(t)}/messages`, {
      withdraw: !0
    }),
    Decide: (e, t, n, r) => Helper_320_op(e, `${Helper_318_np(e)}/approvals/${encodeURIComponent(t)}`, r == null ? {
      choice: n
    } : {
      choice: n,
      params: r
    }),
    Schedules: e => Helper_319_ap(`${Helper_318_np(e)}/schedules`),
    AddSchedule: (e, t) => Helper_320_op(e, `${Helper_318_np(e)}/schedules`, t),
    ChangeSchedule: (e, t, n) => Helper_320_op(e, `${Helper_318_np(e)}/schedules/${encodeURIComponent(t)}/change`, n),
    DeleteSchedule: (e, t) => Helper_320_op(e, `${Helper_318_np(e)}/schedules/${encodeURIComponent(t)}/delete`, {}),
    DecideSuggestion: (e, t, n) => Helper_320_op(e, `${Helper_318_np(e)}/suggestions/decide`, {
      suggestion_id: t,
      choice: n
    }),
    Memory: e => Helper_319_ap(`${Helper_318_np(e)}/memory`),
    EditMemory: (e, t, n) => Helper_320_op(e, `${Helper_318_np(e)}/memory/${encodeURIComponent(t)}/change`, {
      change: `edit`,
      text: n
    }),
    ExpireMemory: (e, t) => Helper_320_op(e, `${Helper_318_np(e)}/memory/${encodeURIComponent(t)}/change`, {
      change: `expire`
    }),
    DeleteMemory: (e, t) => Helper_320_op(e, `${Helper_318_np(e)}/memory/${encodeURIComponent(t)}/change`, {
      change: `delete`
    }),
    RollbackMemory: (e, t) => Helper_320_op(e, `${Helper_318_np(e)}/memory/rollback`, {
      to_version: t
    }),
    PetShell: {
      State: () => Helper_319_ap(new URL(`/api/pet-shell`, globalThis.location?.origin ?? `http://127.0.0.1`)),
      Show: (e, {
        node_id: t,
        owner_token: n
      }) => Helper_319_ap(new URL(`/api/pet-shell/show`, globalThis.location?.origin ?? `http://127.0.0.1`), ApiAssistantSetting_({
        agent: e,
        node_id: t,
        owner_token: n,
        origin: globalThis.location?.origin ?? null
      })),
      Hide: () => Helper_319_ap(new URL(`/api/pet-shell/hide`, globalThis.location?.origin ?? `http://127.0.0.1`), ApiAssistantSetting_({}))
    },
    SetModel: (e, t) => Helper_320_op(e, `${Helper_318_np(e)}/model`, {
      model: t
    })
  };

// ── VariableDeclaration · StandbyAgent
var StandbyAgent = `sessionDae-standby-agent`;

// ── FunctionDeclaration · Helper_324_fp
function Helper_324_fp(e) {
  try {
    globalThis.localStorage?.setItem(StandbyAgent, e);
  } catch {}
}

// ── FunctionDeclaration · SessionFile_2
export function SessionFile_2(e) {
  return e === `none` ? `这个节点是 Windows，没有沙箱：智能伙伴开的会话改代码、跑测试时，仓库里的代码能读到本机文件、也能联网。请只让智能伙伴处理你信任的仓库。` : null;
}

// ── FunctionDeclaration · Assistant_
function Assistant_({
  off: e = !1,
  shown: t = !1
} = {}) {
  return e ? `智能伙伴还没有开启：点开后可以开启` : t ? `隐藏智能伙伴` : `显示智能伙伴`;
}

// ── VariableDeclaration · StandbyPet_p, StandbyPet_vp, StandbyPet_yp
var StandbyPet_p = `sessionDae-standby-pet`,
  StandbyPet_vp = new Set(),
  StandbyPet_yp = null;

// ── FunctionDeclaration · Helper_332_xp
export function Helper_332_xp() {
  if (StandbyPet_yp != null) return {
    ...StandbyPet_yp
  };
  let e = null;
  try {
    let t = Helper_331_bp()?.getItem(StandbyPet_p);
    e = t == null ? null : JSON.parse(t);
  } catch {
    e = null;
  }
  let t = typeof e == `object` && e ? e : {},
    n = t.size === `s` || t.size === `l` ? t.size : `m`,
    r = t.position,
    i = typeof r == `object` && r && Number.isFinite(r.x) && Number.isFinite(r.y) ? {
      x: r.x,
      y: r.y
    } : null;
  return {
    enabled: t.enabled === !0,
    size: n,
    position: i
  };
}

// ── FunctionDeclaration · Helper_333_Sp
export function Helper_333_Sp(e) {
  let t = {
      ...Helper_332_xp(),
      ...e
    },
    n = Helper_331_bp();
  if (n == null) StandbyPet_yp = t;else try {
    n.setItem(StandbyPet_p, JSON.stringify(t)), StandbyPet_yp = null;
  } catch {
    StandbyPet_yp = t;
  }
  for (let e of Array.from(StandbyPet_vp)) try {
    e();
  } catch {}
}

// ── FunctionDeclaration · Helper_334_Cp
export function Helper_334_Cp(e) {
  let t = t => {
    (t.key == null || t.key === StandbyPet_p) && (StandbyPet_yp = null, e());
  };
  StandbyPet_vp.add(e);
  try {
    globalThis.addEventListener?.(`storage`, t);
  } catch {}
  return () => {
    StandbyPet_vp.delete(e);
    try {
      globalThis.removeEventListener?.(`storage`, t);
    } catch {}
  };
}

// ── FunctionDeclaration · Assistant_2
export function Assistant_2({
  desktop: e = !1,
  running: t = !1
} = {}) {
  return e && t ? {
    mode: `desktop_on`,
    label: `隐藏伙伴`
  } : e ? {
    mode: `desktop`,
    label: `显示伙伴`
  } : {
    mode: `page`,
    label: `显示伙伴`
  };
}

// ── VariableDeclaration · Assistant_336_Tp
var Assistant_336_Tp = `#standby-open=`;

// ── FunctionDeclaration · Helper_337_Ep
function Helper_337_Ep(e) {
  if (typeof e != `string` || !e.startsWith(Assistant_336_Tp)) return null;
  let [t, n, r] = e.slice(14).split(`:`);
  if (typeof t != `string` || t === ``) return null;
  let i = e => typeof e == `string` && e !== `` && e !== `-` ? e : null;
  return {
    agent: t,
    request_id: i(n),
    session_id: i(r)
  };
}

// ── FunctionDeclaration · Helper_338_em
function Helper_338_em(e) {
  return Helper_316_ep(e, `standby-open`);
}

// ── FunctionDeclaration · AssistantPairing_
function AssistantPairing_(e, t) {
  return t == null ? `这个浏览器存不了令牌（可能是隐私窗口或禁用了站点数据），没有配对。请换一个浏览器再配对。` : `智能伙伴 ${e} 已建好，但这个浏览器存不了令牌（可能是隐私窗口或禁用了站点数据），所以没有配对。请先记下主人令牌：${t} —— 它只显示这一次。换个浏览器后粘贴到配对框里即可。`;
}

// ── VariableDeclaration · SettingsLogin_
function SettingsLogin_(e) {
  return new Promise(t => setTimeout(t, e));
}

// ── VariableDeclaration · SettingsLogin_ym, SettingsLogin_xm, useAssistantStore
export var SettingsLogin_ym = {
    first_ms: 3e3,
    every_ms: 2e3,
    limit_ms: 12e4
  },
  SettingsLogin_xm = {
    refresh: 0,
    agents_sent: 0,
    agents_applied: 0,
    pet_shell: 0,
    verify: 0,
    hint_timer: null,
    stream_clear_timer: null,
    auto_pair_tried: new Set()
  },
  useAssistantStore = CreateStore_((e, t) => {
    let n = async (n, r) => {
      if (n.ok) return e({
        busy: !1,
        write_error: null,
        needs_pairing: !1
      }), await t().Refresh(), !0;
      n.status === 0 && t().Refresh();
      let i = n.status === 401 || n.status === 403,
        a = r != null && t().agent === r;
      i && a && (SettingsLogin_xm.verify += 1);
      let o = i && a ? {
        agent: r,
        state: n.status === 401 ? `stale` : `none`
      } : t().pair_check;
      return e({
        busy: !1,
        needs_pairing: i && a,
        write_error: i ? a ? `需要先配对这个浏览器：按上面的步骤配对后再试` : `智能伙伴 ${r ?? ``} 需要先配对这个浏览器` : n.error,
        ...(i && a ? {
          pair_check: o,
          paired: !1
        } : {})
      }), !1;
    };
    return {
      available: null,
      pet_shell: null,
      reachable: !0,
      agents: [],
      agent: null,
      requests: [],
      approvals: [],
      notices: [],
      selected_request_id: null,
      detail: null,
      stream: null,
      open: !1,
      lists_agent: null,
      loading: !1,
      error: null,
      busy: !1,
      write_error: null,
      needs_pairing: !1,
      paired: !1,
      seen_notice_at: null,
      pair_notice: null,
      pair_check: null,
      faulted: [],
      setting: null,
      restarting: !1,
      creating: !1,
      setup_error: null,
      async Probe() {
        let n = ++SettingsLogin_xm.agents_sent,
          r = await ApiAssistantSetting_lp.Agents();
        if (n < SettingsLogin_xm.agents_applied) return;
        if (!r.ok) {
          SettingsLogin_xm.agents_applied = n, e(Helper_343_pm(r.status, t().available)), r.status === 404 && t().LoadSetting();
          return;
        }
        SettingsLogin_xm.agents_applied = n;
        let i = Helper_346_gm(r, `agents`);
        if (i == null) return;
        let a = StandbyNoticesSeen_5(i, t().agent),
          o = t().lists_agent === a;
        !o && !t().reachable && t().Refresh(), e({
          available: !0,
          reachable: o ? !0 : t().reachable,
          agents: i,
          faulted: Helper_344_mm(r.value),
          agent: a,
          paired: Helper_342_fm(t().pair_check, a, a != null && Helper_312_Cf(a) != null),
          seen_notice_at: a == null ? null : Helper_340_um(a)
        });
      },
      async LoadPetShell() {
        let t = ++SettingsLogin_xm.pet_shell,
          n = await ApiAssistantSetting_lp.PetShell.State();
        t === SettingsLogin_xm.pet_shell && (n.ok && typeof n.value?.desktop == `boolean` ? e({
          pet_shell: n.value
        }) : !n.ok && n.status !== 0 && e({
          pet_shell: {
            ...Util_347_m
          }
        }));
      },
      async Refresh() {
        let n = ++SettingsLogin_xm.refresh;
        e({
          loading: !0
        });
        let r = ++SettingsLogin_xm.agents_sent;
        t().LoadPetShell();
        let i = await ApiAssistantSetting_lp.Agents();
        if (n !== SettingsLogin_xm.refresh) return;
        if (!i.ok) {
          e({
            loading: !1,
            ...Helper_343_pm(i.status, t().available),
            error: i.status === 404 ? null : i.error
          }), i.status === 404 && t().LoadSetting();
          return;
        }
        let a = Helper_346_gm(i, `agents`);
        if (a == null) {
          e({
            loading: !1,
            error: RefreshNode
          });
          return;
        }
        let o = r >= SettingsLogin_xm.agents_applied;
        o && (SettingsLogin_xm.agents_applied = r);
        let s = o ? a : t().agents;
        o && e({
          faulted: Helper_344_mm(i.value)
        });
        let c = StandbyNoticesSeen_5(s, t().agent);
        if (c == null) {
          e({
            loading: !1,
            available: !0,
            reachable: !0,
            agents: s,
            agent: null,
            requests: [],
            approvals: [],
            notices: [],
            detail: null,
            stream: null,
            error: null
          });
          return;
        }
        let l = t().selected_request_id,
          [u, d, f, p] = await Promise.all([ApiAssistantSetting_lp.Requests(c), ApiAssistantSetting_lp.Approvals(c), ApiAssistantSetting_lp.Notices(c), l == null ? Promise.resolve(null) : ApiAssistantSetting_lp.Request(c, l)]);
        if (n !== SettingsLogin_xm.refresh) return;
        let m = Helper_346_gm(u, `requests`),
          h = Helper_346_gm(d, `approvals`),
          g = Helper_346_gm(f, `notices`),
          _ = u.ok && m == null || d.ok && h == null || f.ok && g == null,
          v = [u, d, f].find(e => !e.ok);
        let st = t().stream,
          de = p == null ? null : p.ok ? p.value : t().detail,
          sc = st != null && de != null && (st.agent == null || c === st.agent) && (st.request_id == null || de.request?.request_id === st.request_id) && (Array.isArray(de.thread) ? de.thread : []).some(e => (e.kind === `coordinator_reply` || e.kind === `clarification_asked`) && Date.parse(e.ts ?? 0) >= st.at - 2000);
        e({
          loading: !1,
          available: !0,
          reachable: [u, d, f].every(e => e.ok || e.status !== 0),
          agents: s,
          agent: c,
          requests: u.ok && m != null ? m : t().requests,
          approvals: d.ok && h != null ? h : t().approvals,
          lists_agent: u.ok && d.ok && m != null && h != null ? c : t().lists_agent,
          notices: f.ok && g != null ? g : t().notices,
          detail: p == null ? null : p.ok ? p.value : t().detail,
          error: v == null ? _ ? RefreshNode : null : v.error,
          paired: Helper_342_fm(t().pair_check, c, Helper_312_Cf(c) != null),
          seen_notice_at: Helper_340_um(c),
          ...(sc ? { stream: null } : {})
        });
      },
      Open(n = void 0) {
        return e({
          open: !0,
          ...(n === void 0 ? {} : {
            selected_request_id: n,
            detail: null
          })
        }), t().Refresh().then(() => t().VerifyPairing());
      },
      async ConsumeOpenLink() {
        let e = globalThis.location,
          n = e == null ? null : Helper_337_Ep(e.hash);
        if (n != null) {
          try {
            globalThis.history?.replaceState(globalThis.history.state, ``, `${e.pathname}${e.search}${Helper_338_em(e.hash)}`);
          } catch {}
          await t().OpenFromPet(n);
        }
      },
      async OpenFromPet(n) {
        typeof n?.agent == `string` && n.agent !== `` && t().agents.length === 0 && (await t().Refresh()), typeof n?.agent == `string` && n.agent !== `` && t().agents.some(e => e.name === n.agent) && t().agent !== n.agent && (Helper_324_fp(n.agent), e({
          agent: n.agent,
          requests: [],
          approvals: [],
          notices: [],
          selected_request_id: null,
          detail: null
        }));
        let r = function (e) {
          let t = typeof e?.request_id == `string` && e.request_id !== `` ? e.request_id : null,
            n = typeof e?.session_id == `string` && e.session_id !== `` ? e.session_id : null;
          return n == null ? t == null ? {
            kind: `assistant`,
            request_id: null,
            session_id: null
          } : {
            kind: `request`,
            request_id: t,
            session_id: null
          } : {
            kind: `session`,
            request_id: t,
            session_id: n
          };
        }(n);
        if (r.kind === `session`) {
          let {
              OpenSessionInMain: e
            } = await preloadDeps_(async () => {
              let {
                OpenSessionInMain: e
              } = await Promise.resolve().then(() => Teams_681_lS);
              return {
                OpenSessionInMain: e
              };
            }, void 0),
            t = useSessionStore.getState().sessions.find(e => e.id === r.session_id);
          if (t != null) {
            e(t);
            return;
          }
        }
        await t().Open(r.request_id ?? void 0);
      },
      Close() {
        e({
          open: !1
        });
      },
      SelectAgent(n) {
        n !== t().agent && t().agents.some(e => e.name === n) && (Helper_324_fp(n), e({
          agent: n,
          requests: [],
          approvals: [],
          notices: [],
          selected_request_id: null,
          detail: null,
          stream: null,
          write_error: null,
          needs_pairing: !1,
          paired: Helper_342_fm(t().pair_check, n, Helper_312_Cf(n) != null),
          seen_notice_at: Helper_340_um(n)
        }), t().Refresh().then(() => t().VerifyPairing()));
      },
      SelectRequest(n) {
        e({
          selected_request_id: n,
          detail: null,
          stream: null,
          write_error: null
        }), t().Refresh();
      },
      async Submit(r) {
        let i = t().agent;
        if (i == null || r.trim() === ``) return !1;
        e({
          busy: !0,
          write_error: null,
          stream: null
        });
        let a = await ApiAssistantSetting_lp.Submit(i, r),
          o = await n(a, i);
        return o && a.ok && t().agent === i && t().SelectRequest(a.value.request_id), o;
      },
      async Send(r) {
        let i = t().agent,
          a = t().selected_request_id;
        return i == null || a == null || r.trim() === `` ? !1 : (e({
          busy: !0,
          write_error: null,
          stream: null
        }), n(await ApiAssistantSetting_lp.Message(i, a, r), i));
      },
      async Withdraw(r) {
        let i = t().agent;
        return i != null && (e({
          busy: !0,
          write_error: null
        }), n(await ApiAssistantSetting_lp.Withdraw(i, r), i));
      },
      async Decide(r, i, a) {
        let o = t().agent;
        return o != null && (e({
          busy: !0,
          write_error: null
        }), n(await ApiAssistantSetting_lp.Decide(o, r, i, a), o));
      },
      async SetModel(r) {
        let i = t().agent,
          a = t().agents.find(e => e.name === i)?.model ?? null;
        return i == null || r.trim() === `` || r === a ? !1 : (e({
          busy: !0,
          write_error: null
        }), n(await ApiAssistantSetting_lp.SetModel(i, r), i));
      },
      async SavePairing(n) {
        let r = t().agent,
          i = n.trim();
        if (r == null || i === ``) return !1;
        let a = await ApiAssistantSetting_lp.WhoAmI(r, i);
        if (t().agent !== r) return !1;
        let o = Helper_341_dm(a);
        return o === `owner` || !a.ok && a.status === 0 ? Helper_313_wf(r, i) ? (SettingsLogin_xm.verify += 1, e({
          pair_check: {
            agent: r,
            state: o === `owner` ? `owner` : `unreachable`
          },
          paired: !0,
          needs_pairing: !1,
          write_error: null,
          pair_notice: o === `owner` ? {
            ok: !0,
            text: `已和智能伙伴 ${r} 配对，这个浏览器可以交事情、回复和审批了。`
          } : {
            ok: !0,
            text: `已保存智能伙伴 ${r} 的令牌（暂时连不上节点验证，首次操作时会再确认）。`
          }
        }), !0) : (e({
          pair_notice: {
            ok: !1,
            text: AssistantPairing_(r, null)
          }
        }), !1) : (e({
          pair_notice: {
            ok: !1,
            text: o === `stale` ? `这个令牌不是智能伙伴 ${r} 当前的主人令牌（可能是别的智能伙伴的，或已被重置），没有保存。` : o === `unreachable` ? `节点暂时没能验证这个令牌（${a.ok ? `未知错误` : a.error}），没有保存，稍后再试。` : `这个令牌没有主人身份，没有保存。`
          }
        }), !1);
      },
      async AutoPair(n) {
        let r = await ApiAssistantSetting_lp.AutoPair(n);
        if (r.ok && typeof r.value?.token == `string` && r.value.token !== ``) {
          return Helper_313_wf(n, r.value.token) ? {
            ok: !0,
            status: 200
          } : {
            ok: !1,
            status: 0
          };
        }
        return {
          ok: !1,
          status: r.ok ? 0 : r.status
        };
      },
      async VerifyPairing() {
        let n = t().agent;
        if (n == null) return;
        let r = ++SettingsLogin_xm.verify;
        t().pair_check?.agent !== n && e({
          pair_check: {
            agent: n,
            state: `checking`
          }
        });
        let i = await ApiAssistantSetting_lp.WhoAmI(n);
        if (r !== SettingsLogin_xm.verify || t().agent !== n) return;
        let a = Helper_341_dm(i);
        // 本地桌面应用：这个浏览器缺少或失效配对令牌时，服务端自动签发一枚新令牌并存入 localStorage，
        // 无需手动运行 standby-cli pair（仅本机回环 + 本地模式允许；其他情况返回 403 走原有手动流程）。
        if ((a === `none` || a === `stale`) && !SettingsLogin_xm.auto_pair_tried.has(n)) {
          SettingsLogin_xm.auto_pair_tried.add(n);
          let v = await t().AutoPair(n);
          if (r !== SettingsLogin_xm.verify || t().agent !== n) return;
          if (v.ok) {
            e({
              pair_check: {
                agent: n,
                state: `owner`
              },
              paired: !0,
              needs_pairing: !1,
              write_error: null
            });
            return;
          }
          if (v.status === 0) SettingsLogin_xm.auto_pair_tried.delete(n); // 临时网络错误允许下次校验再试
        }
        let o = t().pair_check,
          s = a === `unreachable` && o?.agent === n && o.state !== `checking` ? o : {
            agent: n,
            state: a
          };
        e({
          pair_check: s,
          paired: Helper_342_fm(s, n, Helper_312_Cf(n) != null),
          ...(s.state === `owner` ? {
            needs_pairing: !1
          } : {})
        });
      },
      ForgetPairing() {
        let n = t().agent;
        n != null && function (e) {
          try {
            globalThis.localStorage?.removeItem(StandbyOwnerToken_(e));
          } catch {}
        }(n), SettingsLogin_xm.verify += 1, e({
          paired: !1,
          pair_check: n == null ? null : {
            agent: n,
            state: `none`
          }
        });
      },
      MarkNoticesSeen() {
        let n = t().agent,
          r = t().notices[0]?.at ?? null;
        n != null && r != null && (function (e, t) {
          try {
            globalThis.localStorage?.setItem(StandbyNoticesSeen_4(e), t);
          } catch {}
        }(n, r), e({
          seen_notice_at: r
        }));
      },
      async ConsumePairLink() {
        let n = globalThis.location;
        if (n == null) return;
        let r = Helper_315_Ef(n.hash);
        if (r == null) return;
        try {
          globalThis.history?.replaceState(globalThis.history.state, ``, `${n.pathname}${n.search}${Helper_317_tp(n.hash)}`);
        } catch {}
        let i = await ApiAssistantSetting_lp.WhoAmI(r.agent, r.token);
        if (i.ok && i.value.role === `owner`) {
          if (!Helper_313_wf(r.agent, r.token)) {
            e({
              pair_notice: {
                ok: !1,
                text: AssistantPairing_(r.agent, null)
              }
            }), await t().Open();
            return;
          }
          SettingsLogin_xm.verify += 1, Helper_324_fp(r.agent), e({
            agent: r.agent,
            paired: !0,
            needs_pairing: !1,
            write_error: null,
            pair_check: {
              agent: r.agent,
              state: `owner`
            },
            pair_notice: {
              ok: !0,
              text: `已和智能伙伴 ${r.agent} 配对，这个浏览器可以交事情、回复和审批了。`
            }
          }), await t().Open();
        } else if (!i.ok && i.status === 0) {
          if (Helper_312_Cf(r.agent) != null) {
            e({
              pair_notice: {
                ok: !1,
                text: `节点暂时无法验证智能伙伴 ${r.agent} 的配对链接，这个浏览器已有的配对没有改动，请稍后重新打开链接。`
              }
            }), await t().Open();
            return;
          }
          if (!Helper_313_wf(r.agent, r.token)) {
            e({
              pair_notice: {
                ok: !1,
                text: AssistantPairing_(r.agent, null)
              }
            }), await t().Open();
            return;
          }
          SettingsLogin_xm.verify += 1, Helper_324_fp(r.agent), e({
            agent: r.agent,
            paired: !0,
            pair_check: {
              agent: r.agent,
              state: `unreachable`
            },
            pair_notice: {
              ok: !0,
              text: `已保存智能伙伴 ${r.agent} 的配对（暂时无法连到节点验证，首次操作时会再确认）。`
            }
          }), await t().Open();
        } else e({
          pair_notice: {
            ok: !1,
            text: !i.ok && i.status === 401 ? `配对链接无效：令牌可能已被重置，或者这个链接是给另一个节点 / 另一个智能伙伴的（链接里的智能伙伴：${r.agent}）。请在对应节点上重新运行 standby-cli pair 拿新链接。` : i.ok ? `这个链接里的令牌不是主人令牌，没有配对。` : `配对没有成功：${i.error}`
          }
        }), await t().Open();
      },
      DismissPairNotice() {
        e({
          pair_notice: null
        });
      },
      async LoadSetting() {
        let t = await ApiAssistantSetting_cp.Get();
        t.ok ? e({
          setting: t.value
        }) : e({
          setup_error: `没能读取智能伙伴设置：${t.error}`
        });
      },
      async SetEnabled(t) {
        e({
          setup_error: null
        });
        let n = await ApiAssistantSetting_cp.Set(t);
        return n.ok ? (e({
          setting: n.value
        }), !0) : (e({
          setup_error: `没能保存：${n.error}`
        }), !1);
      },
      async RestartServer() {
        var n;
        e({
          restarting: !0,
          setup_error: null
        });
        let r = await ApiAssistantSetting_cp.Restart();
        if (!r.ok) return e({
          restarting: !1,
          setup_error: r.status === 403 ? `只能从节点本机的页面重启。请在节点上重启 sessionDae 服务（重启后设置生效）。` : `重启没有成功：${r.error}`
        }), !1;
        await SettingsLogin_(SettingsLogin_ym.first_ms);
        let i = Date.now();
        for (; Date.now() - i < SettingsLogin_ym.limit_ms;) {
          let n = await ApiAssistantSetting_cp.Get();
          if (n.ok && !n.value.restart_needed) return e({
            setting: n.value,
            restarting: !1
          }), await t().Probe(), t().open && (await t().Refresh()), !0;
          await SettingsLogin_(SettingsLogin_ym.every_ms);
        }
        return e({
          restarting: !1,
          setup_error: `等了 ${(n = SettingsLogin_ym.limit_ms) >= 6e4 ? `${Math.round(n / 6e4)} 分钟` : `${Math.max(1, Math.round(n / 1e3))} 秒`}服务还没恢复。请刷新页面看看；如果仍然打不开，检查节点上的 sessionDae 服务。`
        }), !1;
      },
      async CreateAgent(n) {
        e({
          creating: !0,
          setup_error: null
        });
        let r = await ApiAssistantSetting_lp.CreateAgent(n);
        if (!r.ok) return e({
          creating: !1,
          setup_error: r.code === `STANDBY_LOGIN_REQUIRED` ? `建智能伙伴需要先在这个浏览器里登录节点（左上角头像 → 登录），然后再试。` : r.status === 409 ? `已经有一个叫 ${n.name} 的智能伙伴了，换个名字。` : `没能建好：${r.error}`
        }), !1;
        let {
            agent: i,
            token: a,
            fault: o
          } = r.value,
          s = Helper_313_wf(i, a);
        if (o != null) return e({
          creating: !1,
          setup_error: `智能伙伴 ${i} 建好了，但没能加载：${o.reason ?? `未知原因`}。处理办法见下面的「故障」说明。`,
          ...(s ? {} : {
            pair_notice: {
              ok: !1,
              text: AssistantPairing_(i, a)
            }
          })
        }), await t().Refresh(), !1;
        SettingsLogin_xm.verify += 1, e({
          creating: !1,
          pair_check: {
            agent: i,
            state: s ? `owner` : `none`
          },
          needs_pairing: !1,
          pair_notice: s ? {
            ok: !0,
            text: `已建好智能伙伴 ${i}，这个浏览器已经和它配好对，可以直接交事情了。`
          } : {
            ok: !1,
            text: AssistantPairing_(i, a)
          }
        });
        let c = Date.now();
        for (; await t().Refresh(), !(t().agents.some(e => e.name === i) || Date.now() - c >= SettingsLogin_ym.limit_ms);) await SettingsLogin_(SettingsLogin_ym.every_ms);
        return t().agent !== i && t().agents.some(e => e.name === i) && t().SelectAgent(i), !0;
      },
      ClearSetupError() {
        e({
          setup_error: null
        });
      },
      OnChangedHint(e) {
        (e == null || t().agent == null || e === t().agent) && SettingsLogin_xm.hint_timer == null && (SettingsLogin_xm.hint_timer = setTimeout(() => {
          SettingsLogin_xm.hint_timer = null;
          let e = Helper_332_xp().enabled && t().pet_shell?.desktop !== !0;
          t().open || e || Helper_300_sf(Helper_299_of()) ? t().Refresh() : t().Probe();
        }, 250));
      },
      OnStream(n) {
        if (n == null || typeof n.text != `string`) return;
        let r = t();
        if (n.agent != null && r.agent != null && n.agent !== r.agent) return;
        if (n.done === true) {
          if (r.stream == null) return;
          if (n.request_id != null && r.stream.request_id != null && n.request_id !== r.stream.request_id) return;
          e({
            stream: {
              ...r.stream,
              done: !0
            }
          }), SettingsLogin_xm.stream_clear_timer == null && (SettingsLogin_xm.stream_clear_timer = setTimeout(() => {
            SettingsLogin_xm.stream_clear_timer = null;
            let n = t().stream;
            n != null && n.done === !0 && e({
              stream: null
            });
          }, 2500));
          return;
        }
        SettingsLogin_xm.stream_clear_timer != null && (clearTimeout(SettingsLogin_xm.stream_clear_timer), SettingsLogin_xm.stream_clear_timer = null);
        let i = r.stream != null && r.stream.wake_id === (n.wake_id ?? null) && r.stream.request_id === (n.request_id ?? null) ? r.stream.at : Date.now();
        e({
          stream: {
            agent: n.agent ?? null,
            request_id: n.request_id ?? null,
            wake_id: n.wake_id ?? null,
            text: n.text,
            at: i,
            done: !1
          }
        });
      }
    };
  });

// ── VariableDeclaration · Helper_524_o3
export function Helper_524_o3(e) {
  return e.dispatchMeta?.owner?.kind === `standby`;
}

// ── FunctionDeclaration · Helper_525_s3
export function Helper_525_s3(e) {
  let t = new Set(e.map(e => e.id)),
    n = new Map();
  for (let r of e) if (r.parentSessionId && t.has(r.parentSessionId)) {
    let e = n.get(r.parentSessionId) ?? [];
    e.push(r), n.set(r.parentSessionId, e);
  }
  let r = e => (n.get(e) ?? []).filter(e => e.status !== `stopped` && e.status !== `suspended`).length,
    i = [];
  for (let n of e) n.parentSessionId && t.has(n.parentSessionId) || i.push({
    session: n,
    depth: 0,
    active_children: 0
  });
  for (let e = 0; e < i.length; e++) {
    let t = i[e];
    !t.session.parentSessionId && n.has(t.session.id) && (t.active_children = r(t.session.id));
  }
  let a = [];
  for (let e of i) if (!Helper_524_o3(e.session)) {
    a.push(e);
    for (let t of n.get(e.session.id) ?? []) a.push({
      session: t,
      depth: 1,
      active_children: 0
    });
  }
  for (let e of i) if (Helper_524_o3(e.session)) {
    a.push({
      ...e,
      assistant_owned: !0
    });
    for (let t of n.get(e.session.id) ?? []) a.push({
      session: t,
      depth: 1,
      active_children: 0,
      assistant_owned: Helper_524_o3(t)
    });
  }
  return a;
}

// ── FunctionDeclaration · Helper_660_w7
export function Helper_660_w7(e) {
  let t = e / Assistant_659_C7.width,
    n = Assistant_659_C7,
    r = (n.width - n.figure.width) / 2;
  return {
    k: t,
    width: e,
    height: Math.round(n.height * t),
    bubble: {
      top: n.bubble.top * t,
      padX: n.bubble.padX * t,
      padY: n.bubble.padY * t,
      radius: n.bubble.radius * t,
      fontSize: n.bubble.fontSize * t,
      minHeight: n.bubble.minHeight * t,
      maxWidth: n.bubble.maxWidth * e,
      tailAt: n.bubble.tailAt
    },
    figure: {
      left: r * t,
      top: n.figure.top * t,
      width: n.figure.width * t,
      height: n.figure.height * t
    },
    stage: {
      side: n.figure.width / n.art.width * t,
      scaleY: n.figure.height / n.art.height / (n.figure.width / n.art.width)
    },
    shadow: {
      left: (r + n.figure.width * (1 - n.shadow.widthOfFigure) / 2) * t,
      top: (n.figure.top + n.figure.height + n.shadow.below) * t,
      width: n.figure.width * n.shadow.widthOfFigure * t,
      height: n.shadow.height * t
    },
    stars: n.stars.map(r => ({
      left: r.left / 100 * e,
      top: r.top / 100 * n.height * t,
      size: r.size * t,
      delay_s: r.delay_s,
      period_s: r.period_s
    }))
  };
}

// ── FunctionDeclaration · WelcomeModelView
function WelcomeModelView({
  name: e,
  on_name: t,
  models: n,
  model: r,
  on_model: i,
  effort_options: a,
  effort: o,
  on_effort: s,
  busy: c,
  on_submit: l,
  error: u
}) {
  let d = {
      fontSize: 13,
      fontWeight: 600,
      color: DESIGN_TOKENS.ink,
      marginBottom: 6
    },
    f = {
      display: `flex`,
      flexDirection: `column`,
      marginBottom: 16
    };
  return jsxRuntime.jsxs(`div`, {
    style: {
      flex: 1,
      display: `flex`,
      flexWrap: `wrap`,
      alignItems: `center`,
      justifyContent: `center`,
      gap: 48,
      padding: `24px 32px`,
      overflowY: `auto`
    },
    children: [jsxRuntime.jsx(CompanionGoldRgbView, {
      name: e,
      greeting: `嗨，我是智能伙伴！`,
      style: {
        flex: `0 1 360px`,
        minWidth: 0
      }
    }), jsxRuntime.jsxs(`div`, {
      style: {
        flex: `0 1 380px`,
        minWidth: 280,
        display: `flex`,
        flexDirection: `column`
      },
      children: [jsxRuntime.jsx(`div`, {
        style: {
          fontSize: 26,
          fontWeight: 700,
          color: DESIGN_TOKENS.ink,
          letterSpacing: .5
        },
        children: `创建你的智能伙伴`
      }), jsxRuntime.jsx(`div`, {
        style: {
          fontSize: 14,
          color: DESIGN_TOKENS.ink_muted_48,
          margin: `8px 0 26px`
        },
        children: `跟进会话进度，在需要时提醒你。`
      }), jsxRuntime.jsxs(`div`, {
        style: f,
        children: [jsxRuntime.jsx(`label`, {
          style: d,
          htmlFor: `sessionDae-welcome-name`,
          children: `伙伴名称`
        }), jsxRuntime.jsx(`input`, {
          id: `sessionDae-welcome-name`,
          className: `sessionDae-input`,
          style: {
            padding: `9px 12px`,
            fontSize: 14,
            borderRadius: 10,
            border: `1px solid ${DESIGN_TOKENS.hairline}`,
            background: DESIGN_TOKENS.canvas,
            color: DESIGN_TOKENS.ink
          },
          value: e,
          onChange: e => t(e.target.value),
          placeholder: `小写字母、数字、. _ -`
        })]
      }), jsxRuntime.jsxs(`div`, {
        style: f,
        children: [jsxRuntime.jsx(`label`, {
          style: d,
          htmlFor: `sessionDae-welcome-model`,
          children: `模型`
        }), jsxRuntime.jsxs(`select`, {
          id: `sessionDae-welcome-model`,
          style: {
            padding: `9px 12px`,
            fontSize: 14,
            borderRadius: 10,
            border: `1px solid ${DESIGN_TOKENS.hairline}`,
            background: DESIGN_TOKENS.canvas,
            color: DESIGN_TOKENS.ink
          },
          value: r,
          onChange: e => i(e.target.value),
          children: [r !== `` && !n.some(e => e.id === r) && jsxRuntime.jsx(`option`, {
            value: r,
            children: r
          }), n.map(e => jsxRuntime.jsx(`option`, {
            value: e.id,
            children: e.id
          }, e.id))]
        })]
      }), jsxRuntime.jsxs(`div`, {
        style: f,
        children: [jsxRuntime.jsx(`span`, {
          style: d,
          children: `推理强度`
        }), jsxRuntime.jsx(OverlayRgbView, {
          options: a,
          value: o,
          on_pick: s
        })]
      }), u != null && jsxRuntime.jsx(`div`, {
        role: `alert`,
        style: {
          fontSize: 13,
          color: DESIGN_TOKENS.error,
          marginBottom: 12
        },
        children: u
      }), jsxRuntime.jsxs(`button`, {
        type: `button`,
        disabled: c,
        onClick: l,
        style: {
          display: `flex`,
          alignItems: `center`,
          justifyContent: `center`,
          gap: 8,
          padding: `13px 16px`,
          borderRadius: 12,
          border: `none`,
          background: DESIGN_TOKENS.ink,
          color: DESIGN_TOKENS.canvas,
          fontSize: 15,
          fontWeight: 650,
          cursor: c ? `default` : `pointer`,
          opacity: c ? .7 : 1
        },
        children: [c ? `正在创建…` : `创建伙伴`, ` `, jsxRuntime.jsx(`span`, {
          "aria-hidden": !0,
          style: {
            fontSize: 16
          },
          children: `→`
        })]
      }), jsxRuntime.jsx(`div`, {
        style: {
          fontSize: 12.5,
          color: DESIGN_TOKENS.ink_muted_48,
          textAlign: `center`,
          marginTop: 14
        },
        children: `创建后，当前浏览器会自动与伙伴配对。`
      })]
    })]
  });
}

// ── FunctionDeclaration · Input2
export function Input2({
  first: e = !1,
  on_done: t
}) {
  let n = useAssistantStore(),
    r = useAuthGateStore(e => e.email),
    i = useModelsStore(e => e.models),
    a = React.useMemo(() => Helper_235_nl(i), [i]),
    [o, s] = React.useState(() => function (e) {
      let t = (typeof e == `string` ? e.split(`@`)[0] ?? `` : ``).toLowerCase().replace(/[^a-z0-9._-]+/g, `-`).replace(/^[^a-z0-9]+/, ``).slice(0, 64).replace(/[.\-_]+$/, ``);
      return Helper_654_p7(t) ? t : `assistant`;
    }(r)),
    [c, l] = React.useState(``),
    [d, f] = React.useState(!1),
    [m, h] = React.useState(null),
    [g, _] = React.useState(``),
    [v, y] = React.useState(!1),
    b = React.useMemo(() => a.find(e => e.id === c) ?? null, [a, c]),
    x = React.useMemo(() => Helper_656_h7(b), [b]);
  React.useEffect(() => {
    v || _(function (e) {
      let t = Helper_656_h7(e),
        n = e?.reasoning?.supported_efforts,
        r = Array.isArray(n) ? n : [],
        i = e?.reasoning?.default_effort ?? e?.reasoning?.default;
      return typeof i == `string` && t.includes(i) && r.includes(i) ? i : t.includes(`medium`) ? `medium` : t[0];
    }(b));
  }, [v, b]);
  let [S, C] = React.useState(null);
  React.useEffect(() => {
    let e = !1;
    return ApiFetch(`/api/model-settings`).then(e => e.json()).then(t => {
      e || h(typeof t?.settings?.claude?.main_model == `string` ? t.settings.claude.main_model : ``);
    }).catch(() => {
      e || h(``);
    }), () => {
      e = !0;
    };
  }, []);
  let w = n.agents[0]?.model ?? ``;
  React.useEffect(() => {
    d || l(WithMainModel_({
      main_model: m,
      fallback_model: w,
      catalog: a.map(e => e.id)
    }));
  }, [d, m, w, a]);
  let T = async () => {
    let e = ModelSelect_({
      name: o,
      model: c,
      effort: g
    });
    e.ok ? (C(null), (await n.CreateAgent(e.body)) && t?.()) : C(e.error);
  };
  return e ? jsxRuntime.jsx(WelcomeModelView, {
    name: o,
    on_name: s,
    models: a,
    model: c,
    on_model: e => {
      f(!0), l(e);
    },
    effort_options: x,
    effort: g,
    on_effort: e => {
      y(!0), _(e);
    },
    busy: n.creating,
    on_submit: () => void T(),
    error: S ?? n.setup_error
  }) : jsxRuntime.jsxs(`div`, {
    style: Input_a9.card,
    children: [jsxRuntime.jsx(`div`, {
      style: Input_a9.title,
      children: `新建智能伙伴`
    }), jsxRuntime.jsx(`div`, {
      style: Input_a9.detail,
      children: `起个名字、选模型和 effort，就能建好。建好后这个浏览器自动配对，马上就能交事情；之后还能在页头切换模型。`
    }), jsxRuntime.jsxs(`div`, {
      style: Input_a9.grid,
      children: [jsxRuntime.jsx(`label`, {
        style: Input_a9.label,
        children: `名字`
      }), jsxRuntime.jsx(`input`, {
        style: Input_a9.input,
        value: o,
        onChange: e => s(e.target.value),
        placeholder: `小写字母、数字、. _ -`
      }), jsxRuntime.jsx(`label`, {
        style: Input_a9.label,
        children: `模型`
      }), jsxRuntime.jsxs(`select`, {
        style: Input_a9.input,
        value: c,
        onChange: e => {
          f(!0), l(e.target.value);
        },
        children: [c !== `` && !a.some(e => e.id === c) && jsxRuntime.jsx(`option`, {
          value: c,
          children: c
        }), a.map(e => jsxRuntime.jsx(`option`, {
          value: e.id,
          children: e.id
        }, e.id))]
      }), jsxRuntime.jsx(`label`, {
        style: Input_a9.label,
        children: `Effort`
      }), jsxRuntime.jsxs(`select`, {
        style: Input_a9.input,
        value: g,
        onChange: e => {
          y(!0), _(e.target.value);
        },
        children: [g !== `` && !x.includes(g) && jsxRuntime.jsx(`option`, {
          value: g,
          children: g
        }), x.map(e => jsxRuntime.jsx(`option`, {
          value: e,
          children: e
        }, e))]
      })]
    }), (S ?? n.setup_error) != null && jsxRuntime.jsx(`div`, {
      style: Input_a9.error,
      children: S ?? n.setup_error
    }), jsxRuntime.jsxs(`div`, {
      style: {
        display: `flex`,
        gap: 8,
        marginTop: 10
      },
      children: [jsxRuntime.jsxs(`button`, {
        className: `sessionDae-btn sessionDae-btn--primary`,
        style: Input_a9.btn,
        disabled: n.creating,
        onClick: () => void T(),
        children: [jsxRuntime.jsx(Icon, {
          name: `plus`,
          size: 12
        }), ` `, n.creating ? `正在创建…` : `创建`]
      }), t != null && !e && jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn sessionDae-btn--secondary`,
        style: Input_a9.btn,
        disabled: n.creating,
        onClick: () => {
          n.ClearSetupError(), t();
        },
        children: `取消`
      })]
    })]
  });
}

// ── VariableDeclaration · OverlayRgb_T9, OverlayRgb_E9, OverlayRgb_eS, OverlayRgb_tS, OverlayRgb_nS, OverlayRgb_rS, OverlayRgb_iS, OverlayRgb_aS, …
export var OverlayRgb_T9 = `M3 12.1c0-5.2 3.1-8.4 7-8.4s7 3.2 7 8.4c0 1.7-.9 2.8-2.5 2.8H5.5c-1.6 0-2.5-1.1-2.5-2.8Z`,
  OverlayRgb_E9 = `M11.3 3.9c-.1-1.2.8-2.2 1.9-2.3 1.1-.1 2 .7 2 1.6 0 .8-.6 1.4-1.3 1.4-.6 0-1.1-.5-1.1-1.1`,
  OverlayRgb_eS = Object.freeze([{
    x: 7.1,
    y: 7.9,
    w: 1.7,
    h: 4.4,
    rx: .85
  }, {
    x: 11.2,
    y: 7.9,
    w: 1.7,
    h: 4.4,
    rx: .85
  }]),
  OverlayRgb_tS = DESIGN_TOKENS.ink_muted_48,
  OverlayRgb_nS = DESIGN_TOKENS.warning,
  OverlayRgb_rS = DESIGN_TOKENS.led_warning,
  OverlayRgb_iS = DESIGN_TOKENS.on_primary,
  OverlayRgb_aS = DESIGN_TOKENS.canvas_parchment,
  OverlayRgb_oS = `
.sessionDae-buddy-btn {
  position: relative;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 9999px;
  background: transparent;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: transform 0.12s ease, background-color 0.12s ease;
}
.sessionDae-buddy-btn::before {
  content: "";
  position: absolute;
  inset: -4px;
  border-radius: 9999px;
}
.sessionDae-buddy-btn:hover {
  background: rgba(var(--sessionDae-overlay-rgb), 0.06);
}
.sessionDae-buddy-btn:active {
  transform: scale(0.95);
}
.sessionDae-buddy-btn:focus-visible {
  outline: 2px solid rgba(var(--sessionDae-primary-rgb), 0.6);
  outline-offset: 1px;
}
`;

// ── FunctionDeclaration · BuddyBtnView
export function BuddyBtnView({
  on_opened: e
}) {
  let t = useAssistantStore(e => e.available),
    n = useAssistantStore(e => e.open),
    r = useAssistantStore(e => e.agents.find(t => t.name === e.agent) ?? null),
    i = useAssistantStore(e => e.available === !1 && e.setting?.supported === !0);
  if (React.useEffect(() => Helper_328_gp(() => {
    useAssistantStore.getState().Probe();
  }), []), t !== !0 && !i) return null;
  let a = t !== !0,
    o = n && !a,
    s = r?.state.approvals_open ?? 0,
    c = Assistant_({
      off: a,
      shown: o
    });
  return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`style`, {
      children: OverlayRgb_oS
    }), jsxRuntime.jsx(`button`, {
      type: `button`,
      className: `sessionDae-buddy-btn`,
      "aria-label": c,
      "aria-pressed": o,
      title: c,
      onClick: () => {
        let t = useAssistantStore.getState();
        t.open ? t.Close() : (t.Open(), e?.());
      },
      children: jsxRuntime.jsx(WithShownView, {
        shown: o,
        dot: !a && s > 0
      })
    })]
  });
}

// ── FunctionDeclaration · WithSchedulesView
export function WithSchedulesView({
  schedules: e
}) {
  let t = Date.now(),
    n = Helper_517_E4(e, t);
  if (!n) return null;
  let r = n.count > 1 ? ` +${n.count - 1}` : ``,
    i = (e ?? []).map(e => `${Helper_518_e3(e.nextRunAt, t)} · ${e.summary}`).join(`
`);
  return jsxRuntime.jsxs(`span`, {
    style: {
      ...PurpleRgb_J.agent_tag,
      width: `auto`,
      padding: `0 4px`,
      gap: 3
    },
    title: i,
    "aria-label": `Scheduled: ${n.count}`,
    children: [jsxRuntime.jsx(Icon, {
      name: `clock`,
      size: 10
    }), Helper_518_e3(n.nextRunAt, t), r]
  });
}

// ── FunctionDeclaration · DispatchBadge
export function DispatchBadge({
  show: e
}) {
  return e ? jsxRuntime.jsx(`span`, {
    className: `sessionDae-dispatch-badge`,
    style: {
      fontSize: 10,
      color: DESIGN_TOKENS.ink_muted_48,
      background: `rgba(var(--sessionDae-primary-rgb), 0.16)`,
      borderRadius: 8,
      padding: `0 5px`,
      marginLeft: 4,
      lineHeight: `16px`
    },
    children: `智能伙伴`
  }) : null;
}
