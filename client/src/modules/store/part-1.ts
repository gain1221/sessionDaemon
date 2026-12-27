// sessionDae/client/src/modules/store/part-1.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：store — 状态管理基础设施：createStore（getState/setState/subscribe + useSyncExternalStore）与会话 Map 缓存。
// 注：本文件合并了急切初始化环上的 connection/part-1.ts + store/part-1.ts + teams/part-1.ts 三个模块（按语句顺序排列，避免 ESM 循环依赖导致的顶层未初始化）。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { __export } from "../vendor/runtime";
import { PurpleRgb_J, UpdateAppliedHideDelayMs_, UpdateBannerPollMs_ } from "../shared/part-6.ts";
import { useAssistantStore } from "../assistant/part-1.ts";
import { RetryCancel_eK } from "../assistant/part-2.ts";
import { Helper_252_wl, useAuthGateStore, useAuthStore } from "../auth/part-1.ts";
import { Composer_448_hv, Helper_115_Cr, Helper_117_Tr, Helper_126_ci, Helper_453_Tv, Helper_466_y, RestoreApplied_fv, SendInput_vv, SendInput_yv, SessionCreate_ } from "../composer/part-1.ts";
import { Composer_1095_CV } from "../composer/part-4.ts";
import { Composer_1097_TV } from "../composer/part-5.ts";
import { Icon, Icon_532Icon, Icon_739Icon, Icons_500_o4, Icons_739_Cw, WithNameView, WithTaskView } from "../icons/part-1.ts";
import { WithNodeView, WithRoot2 } from "../icons/part-3.ts";
import { ApiFetch, BuildWsUrl_, GetPathNodeId_, Helper_113_xr, Helper_482_m2, Helper_484_h2, Helper_80_cn, Nodes_125_si, Nodes_214_B, Nodes_214_ic, useNodesStore } from "../nodes/part-1.ts";
import { Helper_27_ee, Helper_30_ne, HistoryRequest_, Resize_, SessionList_, useInterruptStore } from "../protocol/part-1.ts";
import { useUiPrefsStore } from "../settings/part-1.ts";
import { Helper_105_pr, Helper_166_ro, Helper_167_io, Helper_170_so, Helper_219_uc, Helper_22_A, Helper_233_el, Helper_272_rd, Helper_273_id, Helper_274_ad, Helper_275_od, Helper_276_sd, Helper_277_cd, Helper_278_ld, Helper_279_ud, Helper_280_dd, Helper_281_fd, Helper_285_gd, Helper_286_d, Helper_287_vd, Helper_288_yd, Helper_290_xd, Helper_350_Cm, Helper_372_mg, Helper_375_g, Helper_426_f0, Helper_69_xt, Helper_71_wt, Helper_91_En, SetRemoteNodeOrigin_, Set_Util_130_di, Set_Util_259_mu, Set_Util_259_pu, Set_Util_90_Tn, Util_109_r, Util_216_oc, Util_218_lc, Util_256_nu, Util_256_uu, Util_259_gu, Util_259_hu, Util_259_mu, Util_259_pu, Util_270_ed, Util_270_td, Util_90_Tn } from "../shared/part-1.ts";
import { Helper_450_v, Helper_463_my, Helper_473_n2, Helper_491_w2, Helper_582_s8, Set_Util_455_ey, Set_Util_462_fy, Set_Util_467_vy, Util_455_ey, Util_459_ay, Util_459_iy, Util_462_fy, Util_462_uy, Util_469_Cy, Util_469_Sy, Util_469_Ty, Util_469_by, Util_469_wy, Util_469_xy, Util_474_r2, Util_490_C2, Util_581_a8, Util_581_o8 } from "../shared/part-2.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { Helper_736_gw, PrimaryRgb } from "../shared/part-3.ts";
import { Helper_1040_cz, Helper_1041_lz, Helper_1047_hz, Helper_1048_gz, Helper_1050_yz, Helper_1093_xV, Helper_1180_bG, SessionStop_z, Util_1039_sz, Util_1051_bz } from "../shared/part-4.ts";
import { BUBBLE_COLOR_TOKENS, Helper_468_yy, Helper_725_nw, useUpdateStore } from "../transcript/part-1.ts";
import { FilePreview_yw, Helper_112_br, Helper_116_wr, Helper_731_dw, WorkspaceFile_ow, WorkspaceNav_, WorkspaceNav_2 } from "../workspace/part-1.ts";

// ── VariableDeclaration · GetOrCreateBaseStore_
function GetOrCreateBaseStore_(e) {
  let t,
    n = new Set(),
    r = (e, r) => {
      let i = typeof e == `function` ? e(t) : e;
      if (!Object.is(i, t)) {
        let e = t;
        t = r ?? (typeof i != `object` || !i) ? i : Object.assign({}, t, i), n.forEach(n => n(t, e));
      }
    },
    i = () => t,
    a = {
      setState: r,
      getState: i,
      getInitialState: () => o,
      subscribe: e => (n.add(e), () => n.delete(e))
    },
    o = t = e(r, i, a);
  return a;
}

// ── VariableDeclaration · UseStoreBase_
function UseStoreBase_(e) {
  return e ? GetOrCreateBaseStore_(e) : GetOrCreateBaseStore_;
}

// ── VariableDeclaration · IdentitySelector_
function IdentitySelector_(e) {
  return e;
}

// ── FunctionDeclaration · UseStoreSelector_
function UseStoreSelector_(e, t = IdentitySelector_) {
  let n = React.useSyncExternalStore(e.subscribe, React.useCallback(() => t(e.getState()), [e, t]), () => t(e.getInitialState()));
  return React.useDebugValue(n), n;
}

// ── VariableDeclaration · CreateStoreHook_
function CreateStoreHook_(e) {
  let t = UseStoreBase_(e),
    n = e => UseStoreSelector_(t, e);
  return Object.assign(n, t), n;
}

// ── VariableDeclaration · CreateStore_
export function CreateStore_(e) {
  return e ? CreateStoreHook_(e) : CreateStoreHook_;
}

// ── VariableDeclaration · GetSessionMapEntry_
export function GetSessionMapEntry_(e) {
  return SessionMapStore_.getState().get(e);
}

// ── VariableDeclaration · SessionMapStore_
export var SessionMapStore_ = CreateStore_(() => new Map());

// ── FunctionDeclaration · Helper_89_wn
export function Helper_89_wn(e, t) {
  let n = new Map(SessionMapStore_.getState());
  t ? n.set(e, t) : n.delete(e), SessionMapStore_.setState(n, !0);
}

// ── FunctionDeclaration · Helper_95_rr
export function Helper_95_rr(e, t) {
  let n = t.parked?.slice() ?? [],
    r = n.pop();
  Helper_89_wn(e, r ? {
    ...r,
    parked: n,
    collapsed: t.collapsed
  } : void 0);
}

// ── FunctionDeclaration · Helper_118_Er
export function Helper_118_Er(e, t, n, r) {
  let i = GetSessionMapEntry_(e.id)?.live;
  return !i?.linked || i.child !== t.id || i.ticket !== t.sideRequestId || !Helper_116_wr(e, t) || t.sideFirstInputStatus !== `failed` && !(r && t.sideFirstInputStatus === `unknown`) ? !1 : (n({
    ...SessionCreate_(e, i.ticket),
    side_retry_session_id: t.id,
    ...(t.sideFirstInputStatus === `unknown` ? {
      side_confirm_retry: !0
    } : {})
  }), !0);
}

// ── FunctionDeclaration · Helper_119_ei
export function Helper_119_ei(e, t, n, r, i) {
  if (i !== `failed` && i !== `delivered`) return;
  let a = e.find(e => e.id === n && e.sideRequestId === r);
  if (!a?.sideParentId) return;
  let o = GetSessionMapEntry_(a.sideParentId),
    s = o && Helper_91_En(o).find(e => e.live.ticket === r)?.live;
  if (!s?.firstInput || a.sideFirstInputStatus === `delivered` || s.firstInput.state === `finished`) return;
  if (i === `delivered` || s.firstInput.state === `waiting`) {
    s.firstInput.state = `finished`;
    return;
  }
  let c = e.find(e => e.id === a.sideParentId);
  c && Helper_117_Tr(s, c, {
    ...a,
    sideFirstInputStatus: i
  }, t);
}

// ── FunctionDeclaration · Helper_121_ni
export function Helper_121_ni(e = SessionMapStore_.getState()) {
  let t = [];
  for (let n of e.values()) for (let e of Helper_91_En(n)) e.live.child && t.push(e.live.child);
  return t;
}

// ── FunctionDeclaration · Helper_124_ai
export function Helper_124_ai(e) {
  for (let [t, n] of Util_109_r) (n.deleting === e || n.parent === e) && Util_109_r.delete(t);
  for (let [t, n] of SessionMapStore_.getState()) t === e ? (Helper_105_pr(n.live.ticket), Helper_89_wn(t)) : n.live.child === e ? Helper_95_rr(t, n) : n.parked?.some(t => t.live.child === e) && Helper_89_wn(t, {
    ...n,
    parked: n.parked.filter(t => t.live.child !== e)
  });
}

// ── ExpressionStatement · (无)
SessionMapStore_.subscribe((e, t) => {
  try {
    if (typeof sessionStorage > `u`) return;
    let n = Helper_126_ci(e);
    n !== Helper_126_ci(t) && (sessionStorage.setItem(Nodes_125_si, n), e.size && localStorage.setItem(Nodes_125_si, n));
  } catch {}
});

// ── FunctionDeclaration · Helper_128_li
function Helper_128_li(e, t, n, r = !0) {
  let i = [];
  try {
    let e = JSON.parse(n ?? sessionStorage.getItem(Nodes_125_si) ?? localStorage.getItem(Nodes_125_si) ?? `[]`);
    Array.isArray(e) && (i = e.filter(e => e && Array.isArray(e.children)));
  } catch {}
  let a = new Map(e.map(e => [e.id, e])),
    o = e => !!e && !e.readOnly && e.cliBackendId !== `pi` && e.status !== `stopped` && e.status !== `error`,
    s = SessionMapStore_.getState(),
    c = new Map(s);
  for (let [e, t] of s) t.live.linked && c.delete(e);
  let l = new Map(),
    u = new Set(),
    d = new Map();
  for (let e of a.values()) {
    e.sideRequestId && d.set(e.sideRequestId, e.sideParentId);
    let n = e.status === `stopped` && !!e.sideRequestId && !e.readOnly && e.cliBackendId !== `pi`;
    if (!e.sideParentId || !o(e) && !n) continue;
    let i = a.get(e.sideParentId);
    if (!i || !o(i) || i.sideParentId !== null || !i.workspace || i.workspace !== e.workspace || e.id === i.id || e.sideRequestId && Helper_112_br(e, e.sideRequestId, r ? t : void 0)) continue;
    let s = l.get(i.id) ?? [];
    s.push(e), l.set(i.id, s);
  }
  for (let [e, t] of s) {
    if (!t.live.linked || t.live.child) continue;
    let n = a.get(e),
      r = t.live.ticket;
    !n || !o(n) || n.sideParentId !== null || n.workspace !== t.origin.workspace || d.has(r) && d.get(r) !== e ? (Helper_105_pr(r), c.delete(e)) : (u.add(e), l.has(e) || c.set(e, {
      ...t,
      parked: t.parked?.filter(e => e.live.draft) ?? []
    }));
  }
  for (let [e, n] of l) {
    let l = a.get(e),
      d = s.get(e),
      f = d?.live.linked && d.origin.workspace === l.workspace ? d : void 0,
      p = i.find(t => t.parent === e),
      m = f ? Helper_91_En(f) : [],
      h = e => {
        let t = p?.children.indexOf(e.id) ?? -1;
        return t < 0 ? 1 / 0 : t;
      },
      g = n.sort((e, t) => h(e) - h(t)).map(e => {
        let n = m.find(t => t.live.child === e.id || !t.live.child && t.live.ticket === e.sideRequestId),
          i = Helper_71_wt(e.name) ?? e.name;
        return n ? (Helper_105_pr(n.live.ticket), n.live.child || Helper_113_xr(n.live, e.id), o(e) && r && n.origin.workspace === e.workspace && Helper_117_Tr(n.live, l, e, t), n.live.child && (n.live.question || !i) ? n : {
          ...n,
          live: {
            ...n.live,
            child: e.id,
            question: n.live.question || i
          }
        }) : {
          origin: {
            workspace: l.workspace,
            context: ``
          },
          live: {
            question: i,
            child: e.id,
            ticket: e.sideRequestId || e.id,
            linked: !0,
            order: Set_Util_90_Tn(Util_90_Tn + 1),
            send: t
          }
        };
      });
    if (g.push(...m.filter(e => e.live.draft && e.live.ticket !== f?.live.ticket)), f && u.has(e) && !g.some(e => e.live.ticket === f.live.ticket)) {
      c.set(e, {
        ...f,
        parked: g
      });
      continue;
    }
    let _ = g.find(e => e.live.ticket === f?.live.ticket) ?? g.find(e => e.live.child === p?.selected) ?? g[0];
    c.set(e, {
      ..._,
      collapsed: f ? f.collapsed : !(p?.collapsed === !1 && Array.isArray(p.children) && g.some(e => p.children.includes(e.live.child))),
      parked: g.filter(e => e !== _)
    });
  }
  if (e.some(e => e.sideParentId !== void 0) || typeof location < `u` && !Helper_80_cn()) {
    SessionMapStore_.setState(c, !0);
    return;
  }
  let f = new Set([...c.keys(), ...Helper_121_ni(c)]);
  for (let e of i) {
    let n = a.get(e?.parent);
    if (!n || !o(n) || f.has(n.id) || !Array.isArray(e.children)) continue;
    let r = [];
    for (let i of e.children) {
      let e = a.get(i);
      if (!e || !o(e) || e.workspace !== n.workspace || i === n.id || f.has(i)) continue;
      let s = Helper_71_wt(e.name);
      if (s === void 0) continue;
      let c = {
        workspace: n.workspace,
        context: ``
      };
      r.push({
        origin: c,
        live: {
          question: s,
          child: i,
          ticket: Helper_69_xt(),
          order: Set_Util_90_Tn(Util_90_Tn + 1),
          send: t
        }
      }), f.add(i);
    }
    if (r.length) {
      let t = r.find(t => t.live.child === e.selected) ?? r[0];
      c.set(n.id, {
        ...t,
        collapsed: e.collapsed === !0,
        parked: r.filter(e => e !== t)
      }), f.add(n.id);
    }
  }
  SessionMapStore_.setState(c, !0);
}

// ── FunctionDeclaration · Helper_143_ea
export async function Helper_143_ea(e) {
  let t = e.sleep_impl ?? (e => new Promise(t => setTimeout(t, e)));
  for (let n = 1; n <= e.max_attempts && !e.should_stop?.(); n += 1) {
    await useAuthGateStore.getState().Refresh();
    let r = useAuthGateStore.getState().state;
    if (r !== `unknown`) return r;
    if (e.should_stop?.() || n >= e.max_attempts) break;
    await t(Math.min(e.base_delay_ms * 2 ** (n - 1), e.max_delay_ms));
  }
  return useAuthGateStore.getState().state;
}

// ── ExpressionStatement · (无)
(function (e) {
  Set_Util_130_di(e);
})(() => useAuthGateStore.getState().MarkUnauthed_());

// ── VariableDeclaration · Connection_145_ta, Connection_145_na, Connection_145_ra
export var Connection_145_ta = [`registering`, `connecting`, `online`, `ready`, `offline`],
  Connection_145_na = 3e5,
  Connection_145_ra = 3e4;

// ── FunctionDeclaration · Helper_146_ia
export function Helper_146_ia(e) {
  return e.state === `connecting` || e.state === `ready` || e.state === `offline` ? e.state : e.online ? `ready` : `offline`;
}

// ── FunctionDeclaration · Helper_148_sa
export function Helper_148_sa(e) {
  if (!e || typeof e != `object`) return null;
  let t = e;
  if (typeof t.id != `string` || !t.id.trim()) return null;
  let n = t.last_seen;
  return {
    id: t.id,
    display_name: typeof t.display_name == `string` ? t.display_name : null,
    online: t.online === !0,
    last_seen: typeof n == `number` || typeof n == `string` ? n : null,
    is_self: t.is_self === !0,
    ...(Connection_145_ta.includes(t.state) ? {
      state: t.state
    } : {})
  };
}

// ── FunctionDeclaration · ClientInterests_
function ClientInterests_(e, t) {
  if (typeof document > `u` || typeof window > `u`) return () => {};
  let n = ``;
  function r() {
    if (!t() || e.readyState !== WebSocket.OPEN) return;
    let r = typeof navigator < `u` && navigator.onLine === !1 ? `offline` : document.visibilityState === `hidden` ? `hidden` : `visible`;
    if (r !== n) try {
      e.send(JSON.stringify({
        type: `client-interests`,
        link_state: r
      })), n = r;
    } catch {}
  }
  return document.addEventListener(`visibilitychange`, r), window.addEventListener(`offline`, r), window.addEventListener(`online`, r), r(), () => {
    document.removeEventListener(`visibilitychange`, r), window.removeEventListener(`offline`, r), window.removeEventListener(`online`, r);
  };
}

// ── FunctionDeclaration · Helper_165_no
export function Helper_165_no(e) {
  return {
    id: e.id,
    name: e.name,
    workspace: e.workspace,
    status: e.status,
    pid: e.pid,
    createdAt: e.created_at,
    lastActiveAt: e.last_active_at,
    stoppedAt: e.stopped_at,
    costUsd: e.cost_usd,
    contextTokens: e.context_tokens,
    contextLimit: e.context_limit,
    cacheRead: e.cache_read,
    cacheCreation: e.cache_creation,
    inputTokens: e.input_tokens,
    outputTokens: e.output_tokens,
    exitCode: e.exit_code,
    features: e.features,
    cliBackendId: e.cli_backend_id,
    uiGeneration: e.ui_generation,
    wheelSynth: e.wheel_synth,
    fullscreen: e.fullscreen,
    feedback: e.feedback,
    ...(Object.prototype.hasOwnProperty.call(e, `imported_from`) ? {
      importedFrom: e.imported_from ?? null
    } : {}),
    ...(Object.prototype.hasOwnProperty.call(e, `read_only`) ? {
      readOnly: e.read_only === !0
    } : {}),
    ...(Object.prototype.hasOwnProperty.call(e, `workspace_missing`) ? {
      workspaceMissing: e.workspace_missing === !0
    } : {}),
    ...(Object.prototype.hasOwnProperty.call(e, `handoff`) ? {
      handoff: e.handoff ?? null
    } : {}),
    agent: e.agent,
    agentModel: e.agent_model,
    bg: e.bg,
    agents: e.agents,
    nameSource: e.name_source,
    lastRenamedAtCount: e.last_renamed_at_count,
    lastRenameSkipReason: e.last_rename_skip_reason,
    lastRenameSkipAt: e.last_rename_skip_at,
    ...(e.goal_seq === void 0 ? {} : {
      goalSeq: e.goal_seq
    }),
    ...(e.goal === void 0 ? {} : {
      goal: e.goal
    }),
    pendingSchedules: e.pending_schedules ? Helper_166_ro(e.pending_schedules) : [],
    ...(e.side_parent_id === null || typeof e.side_parent_id == `string` ? {
      sideParentId: e.side_parent_id
    } : {}),
    ...(e.side_first_input_status ? {
      sideFirstInputStatus: e.side_first_input_status
    } : {}),
    ...(typeof e.side_request_id == `string` ? {
      sideRequestId: e.side_request_id
    } : {}),
    ...(Object.prototype.hasOwnProperty.call(e, `parent_session_id`) ? {
      parentSessionId: e.parent_session_id ?? null
    } : {}),
    ...(e.dispatch_meta ? {
      dispatchMeta: {
        origin: e.dispatch_meta.origin,
        auqAutoReply: e.dispatch_meta.auq_auto_reply,
        auqDeadlineAt: e.dispatch_meta.auq_deadline_at,
        lastEventAt: e.dispatch_meta.last_event_at,
        ...(e.dispatch_meta.owner?.kind === `standby` ? {
          owner: {
            kind: `standby`,
            agent: String(e.dispatch_meta.owner.agent),
            workItemId: String(e.dispatch_meta.owner.work_item_id)
          }
        } : {})
      }
    } : Object.prototype.hasOwnProperty.call(e, `dispatch_meta`) ? {
      dispatchMeta: null
    } : {}),
    ...(Object.prototype.hasOwnProperty.call(e, `pending_dialog`) ? {
      pendingDialog: Helper_167_io(e.pending_dialog)
    } : {}),
    ...Helper_27_ee(e)
  };
}

// ── FunctionDeclaration · Helper_168_ao
export function Helper_168_ao(e) {
  return e.map(Helper_165_no);
}

// ── FunctionDeclaration · Helper_169_oo
export function Helper_169_oo(e) {
  let t = {};
  return e.id !== void 0 && (t.id = e.id), e.name !== void 0 && (t.name = e.name), e.workspace !== void 0 && (t.workspace = e.workspace), e.status !== void 0 && (t.status = e.status), e.pid !== void 0 && (t.pid = e.pid), e.created_at !== void 0 && (t.createdAt = e.created_at), e.last_active_at !== void 0 && (t.lastActiveAt = e.last_active_at), e.stopped_at !== void 0 && (t.stoppedAt = e.stopped_at), e.cost_usd !== void 0 && (t.costUsd = e.cost_usd), e.context_tokens !== void 0 && (t.contextTokens = e.context_tokens), e.context_limit !== void 0 && (t.contextLimit = e.context_limit), e.cache_read !== void 0 && (t.cacheRead = e.cache_read), e.cache_creation !== void 0 && (t.cacheCreation = e.cache_creation), e.input_tokens !== void 0 && (t.inputTokens = e.input_tokens), e.output_tokens !== void 0 && (t.outputTokens = e.output_tokens), e.exit_code !== void 0 && (t.exitCode = e.exit_code), e.features !== void 0 && (t.features = e.features), e.cli_backend_id !== void 0 && (t.cliBackendId = e.cli_backend_id), e.ui_generation !== void 0 && (t.uiGeneration = e.ui_generation), e.wheel_synth !== void 0 && (t.wheelSynth = e.wheel_synth), e.fullscreen !== void 0 && (t.fullscreen = e.fullscreen), e.feedback !== void 0 && (t.feedback = e.feedback), e.agent !== void 0 && (t.agent = e.agent), e.agent_model !== void 0 && (t.agentModel = e.agent_model), e.bg !== void 0 && (t.bg = e.bg), e.agents !== void 0 && (t.agents = e.agents), e.name_source !== void 0 && (t.nameSource = e.name_source), e.last_renamed_at_count !== void 0 && (t.lastRenamedAtCount = e.last_renamed_at_count), e.last_rename_skip_reason !== void 0 && (t.lastRenameSkipReason = e.last_rename_skip_reason), e.last_rename_skip_at !== void 0 && (t.lastRenameSkipAt = e.last_rename_skip_at), e.goal_seq !== void 0 && (t.goalSeq = e.goal_seq), e.goal !== void 0 && (t.goal = e.goal), e.pending_schedules !== void 0 && (t.pendingSchedules = Helper_166_ro(e.pending_schedules)), Object.assign(t, Helper_27_ee(e)), t;
}

// ── VariableDeclaration · Helper_171_co
export function Helper_171_co(e) {
  return (t, n, r) => {
    let i = r.subscribe;
    return r.subscribe = (e, t, n) => {
      let a = e;
      if (t) {
        let i = n?.equalityFn || Object.is,
          o = e(r.getState());
        a = n => {
          let r = e(n);
          if (!i(o, r)) {
            let e = o;
            t(o = r, e);
          }
        }, n?.fireImmediately && t(o, o);
      }
      return i(a);
    }, e(t, n, r);
  };
}

// ── VariableDeclaration · Store_171_lo, useSessionStore
export var Store_171_lo = [`inputTokens`, `outputTokens`, `cacheRead`, `cacheCreation`, `costUsd`],
  useSessionStore = CreateStore_()(Helper_171_co((e, t) => ({
    sessions: [],
    active_session_id: null,
    snapshot_seq_: new Map(),
    SetSessions(t) {
      e(e => ({
        sessions: t.map(t => {
          let n = e.sessions.find(e => e.id === t.id);
          if (!n) return t;
          let r = Helper_30_ne(n, {
            ...t
          });
          Helper_172_fo(n, r);
          for (let e of Store_171_lo) {
            let i = t[e],
              a = n[e];
            typeof i != `number` || !Number.isFinite(i) ? typeof a == `number` && Number.isFinite(a) && (r[e] = a) : typeof a == `number` && Number.isFinite(a) && i < a && (r[e] = a);
          }
          return r;
        })
      }));
    },
    AddSession(t, n = !1) {
      e(e => e.sessions.some(e => e.id === t.id) ? {
        active_session_id: n ? e.active_session_id : t.id
      } : {
        sessions: [...e.sessions, t],
        active_session_id: n ? e.active_session_id : t.id
      });
    },
    UpdateSession(t, n) {
      e(e => ({
        sessions: e.sessions.map(e => {
          if (e.id !== t) return e;
          let r = {
            ...e,
            ...Helper_30_ne(e, n)
          };
          Helper_172_fo(e, r);
          for (let t of Store_171_lo) {
            let i = n[t];
            if (typeof i != `number` || !Number.isFinite(i)) continue;
            let a = e[t];
            a !== void 0 && typeof a == `number` && i < a && (r[t] = a);
          }
          return r;
        })
      }));
    },
    UpdateFeatures(t, n) {
      e(e => ({
        sessions: e.sessions.map(e => e.id === t ? {
          ...e,
          features: {
            ...e.features,
            ...n
          }
        } : e)
      }));
    },
    RemoveSession(t) {
      e(e => ({
        sessions: e.sessions.filter(e => e.id !== t),
        active_session_id: e.active_session_id === t ? null : e.active_session_id
      }));
    },
    SetActiveSession(t) {
      e({
        active_session_id: t
      });
    },
    AcceptSnapshotSeq(e, n) {
      return n <= (t().snapshot_seq_.get(e) ?? -1) ? !1 : (t().snapshot_seq_.set(e, n), !0);
    },
    ClearAllSnapshotSeqs() {
      t().snapshot_seq_.clear();
    }
  })));

// ── FunctionDeclaration · Helper_172_fo
function Helper_172_fo(e, t) {
  ((e.goalSeq ?? 0) > (t.goalSeq ?? 0) || e.goalSeq === t.goalSeq && e.goal && t.goal?.id === e.goal.id && e.goal.rev > t.goal.rev) && (t.goal = e.goal, t.goalSeq = e.goalSeq);
}

// ── FunctionDeclaration · Helper_215_ac
export function Helper_215_ac(e) {
  return Nodes_214_B.getState().events_.get(e) ?? Nodes_214_ic;
}

// ── FunctionDeclaration · Helper_217_sc
export function Helper_217_sc(e, t) {
  return Nodes_214_B.getState().agent_events_.get(e)?.get(t) ?? Util_216_oc;
}

// ── VariableDeclaration · Store_220_dc
export var Store_220_dc = CreateStore_()((e, t) => ({
  records_: new Map(),
  prepend_seq_: new Map(),
  agent_records_: new Map(),
  agent_prepend_seq_: new Map(),
  agent_ev_floors_: new Map(),
  agent_from_archive_: new Map(),
  partition_arming_: new Map(),
  ArmFromSnapshot(t, n, r) {
    e(e => {
      var i;
      let a = e.records_.get(t),
        o,
        s;
      if (a === void 0 ? o = new Map(e.records_).set(t, (i = n) === void 0 ? Helper_219_uc(!0, `no_history_support`) : i.has_more ? Helper_219_uc(!1) : Helper_219_uc(!0, `server_no_more`)) : a.sleeping ? n !== void 0 && n.has_more ? o = new Map(e.records_).set(t, Helper_219_uc(!1)) : n !== void 0 && !n.has_more && a.sleep_origin === `no_history_support` && (o = new Map(e.records_).set(t, {
        ...a,
        sleep_origin: `server_no_more`
      })) : a.phase === `terminal` && n !== void 0 && n.has_more && (o = new Map(e.records_).set(t, {
        ...Helper_219_uc(!1),
        cursor: a.cursor
      })), r !== void 0) {
        if (r.read_partition === !0) s = {
          partition_arming_: new Map(e.partition_arming_).set(t, !0),
          agent_ev_floors_: new Map(e.agent_ev_floors_).set(t, new Map(Object.entries(r.agent_ev_floors ?? {})))
        };else {
          let n = new Map(e.partition_arming_);
          n.set(t, !1);
          let r = new Map(e.agent_records_);
          r.delete(t);
          let i = new Map(e.agent_ev_floors_);
          i.delete(t), s = {
            partition_arming_: n,
            agent_records_: r,
            agent_ev_floors_: i
          };
        }
      }
      return o === void 0 && s === void 0 ? e : {
        ...(o === void 0 ? {} : {
          records_: o
        }),
        ...s
      };
    });
  },
  ArmFromTrim(t) {
    e(e => {
      let n = e.records_.get(t);
      return n === void 0 || n.sleeping && n.sleep_origin === `server_no_more` ? {
        records_: new Map(e.records_).set(t, Helper_219_uc(!1))
      } : n.phase === `done` && n.hard_capped ? {
        records_: new Map(e.records_).set(t, {
          ...Helper_219_uc(!1),
          cursor: n.cursor
        })
      } : e;
    });
  },
  MarkInFlight(t, n = Date.now()) {
    e(e => {
      let r = e.records_.get(t);
      return r === void 0 || r.sleeping || r.phase !== `armed` ? e : {
        records_: new Map(e.records_).set(t, {
          ...r,
          phase: `in-flight`,
          last_attempt_ts: n
        })
      };
    });
  },
  ReopenFromBudget_(t) {
    e(e => {
      let n = e.records_.get(t);
      return n === void 0 || n.sleeping || n.phase !== `done` || !n.budget_capped ? e : {
        records_: new Map(e.records_).set(t, {
          ...n,
          phase: `armed`,
          budget_capped: !1
        })
      };
    });
  },
  ApplyReply(t, n, r) {
    e(e => {
      let i = new Map(e.prepend_seq_).set(t, (e.prepend_seq_.get(t) ?? 0) + 1),
        a = e.records_.get(t);
      if (a === void 0 || a.sleeping) return {
        prepend_seq_: i
      };
      let o = {
          sleeping: !1,
          reached_begin: !1,
          budget_capped: !1,
          hard_capped: !1,
          continue_pending: !1,
          timeout_count: 0,
          cooldown_until: 0,
          last_attempt_ts: a.last_attempt_ts
        },
        s;
      return s = n.cursor === null ? n.reached_begin ? {
        ...o,
        phase: `done`,
        has_more: !1,
        reached_begin: !0,
        cursor: null
      } : {
        ...o,
        phase: `terminal`,
        has_more: !1,
        cursor: null,
        reason: n.reason
      } : r >= 4e4 ? {
        ...o,
        phase: `done`,
        has_more: !0,
        cursor: n.cursor,
        hard_capped: !0
      } : r >= 3e4 ? {
        ...o,
        phase: `done`,
        has_more: !0,
        cursor: n.cursor,
        budget_capped: !0
      } : {
        ...o,
        phase: `armed`,
        has_more: n.has_more,
        cursor: n.cursor,
        continue_pending: n.events.length === 0
      }, {
        records_: new Map(e.records_).set(t, s),
        prepend_seq_: i
      };
    });
  },
  RearmAfterNodeReturn_(n) {
    let r = e => {
        let {
          reason: t,
          ...n
        } = e;
        return {
          ...n,
          phase: `armed`,
          has_more: !0,
          continue_pending: !1,
          timeout_count: 0,
          cooldown_until: 0
        };
      },
      i = e => e !== void 0 && e.phase === `terminal` && e.reason === `node-required`,
      a = t().records_.get(n),
      o = t().agent_records_.get(n),
      s = o === void 0 ? [] : [...o].filter(([, e]) => i(e)).map(([e]) => e);
    return !i(a) && s.length === 0 ? !1 : (e(e => {
      let t = {};
      if (i(a) && (t.records_ = new Map(e.records_).set(n, r(a))), s.length > 0) {
        let i = new Map(e.agent_records_.get(n));
        for (let e of s) i.set(e, r(i.get(e)));
        t.agent_records_ = new Map(e.agent_records_).set(n, i);
      }
      return t;
    }), !0);
  },
  CheckTimeout(t, n = Date.now()) {
    e(e => {
      let r = e.records_.get(t);
      if (r === void 0 || r.phase !== `in-flight` || n - r.last_attempt_ts < 1e4) return e;
      let i = r.timeout_count + 1;
      return i >= 2 ? {
        records_: new Map(e.records_).set(t, {
          ...r,
          phase: `terminal`,
          reason: `timeout`,
          timeout_count: i
        })
      } : {
        records_: new Map(e.records_).set(t, {
          ...r,
          phase: `armed`,
          timeout_count: i,
          cooldown_until: n + Util_218_lc
        })
      };
    });
  },
  CoolDownElapsed_(e, n = Date.now()) {
    let r = t().records_.get(e);
    return r === void 0 || n >= r.cooldown_until;
  },
  AgentRecord(e, n) {
    return t().agent_records_.get(e)?.get(n);
  },
  MarkInFlightAgent_(t, n, r, i, a) {
    e(e => {
      if (e.partition_arming_.get(t) !== !0) return e;
      let o = e.agent_records_.get(t),
        s = o?.get(n),
        c;
      if (s === void 0) c = Helper_219_uc(!1);else if (s.sleeping || s.phase !== `armed`) return e;else c = s;
      let l = new Map(o ?? new Map());
      return l.set(n, {
        ...c,
        phase: `in-flight`,
        ...(r === void 0 ? {} : {
          anchor_id: r
        }),
        ...(i === void 0 ? {} : {
          agent_ev_floor: i
        }),
        ...(a === void 0 ? {} : {
          last_attempt_ts: a
        })
      }), {
        agent_records_: new Map(e.agent_records_).set(t, l)
      };
    });
  },
  ApplyReplyAgent_(t, n, r, i) {
    e(e => {
      let a = new Map(e.agent_prepend_seq_.get(t) ?? new Map());
      a.set(n, (a.get(n) ?? 0) + 1);
      let o = new Map(e.agent_prepend_seq_).set(t, a),
        s = e.agent_records_.get(t)?.get(n);
      if (s === void 0 || s.sleeping) return {
        agent_prepend_seq_: o
      };
      let c = {
          sleeping: !1,
          reached_begin: !1,
          budget_capped: !1,
          hard_capped: !1,
          continue_pending: !1,
          timeout_count: 0,
          cooldown_until: 0,
          last_attempt_ts: s.last_attempt_ts
        },
        l;
      l = r.cursor === null ? r.reached_begin ? {
        ...c,
        phase: `done`,
        has_more: !1,
        reached_begin: !0,
        cursor: null
      } : {
        ...c,
        phase: `terminal`,
        has_more: !1,
        cursor: null,
        reason: r.reason
      } : i >= 4e4 ? {
        ...c,
        phase: `done`,
        has_more: !0,
        cursor: r.cursor,
        hard_capped: !0
      } : i >= 3e4 ? {
        ...c,
        phase: `done`,
        has_more: !0,
        cursor: r.cursor,
        budget_capped: !0
      } : {
        ...c,
        phase: `armed`,
        has_more: r.has_more,
        cursor: r.cursor,
        continue_pending: r.events.length === 0
      };
      let u = new Map(e.agent_records_.get(t) ?? new Map());
      return u.set(n, l), {
        agent_records_: new Map(e.agent_records_).set(t, u),
        agent_prepend_seq_: o
      };
    });
  },
  ReopenFromBudgetAgent_(n, r) {
    let i = t().agent_records_.get(n)?.get(r);
    return i === void 0 || i.sleeping || i.phase !== `done` || !i.budget_capped ? !1 : (e(e => {
      let t = e.agent_records_.get(n),
        i = t?.get(r);
      if (i === void 0 || i.sleeping || i.phase !== `done` || !i.budget_capped) return e;
      let a = new Map(t);
      return a.set(r, {
        ...i,
        phase: `armed`,
        budget_capped: !1
      }), {
        agent_records_: new Map(e.agent_records_).set(n, a)
      };
    }), !0);
  },
  CheckTimeoutAgent_(t, n, r) {
    e(e => {
      let i = e.agent_records_.get(t),
        a = i?.get(n);
      if (a === void 0 || a.phase !== `in-flight` || r - a.last_attempt_ts < 1e4) return e;
      let o = a.timeout_count + 1,
        s;
      s = o >= 2 ? {
        ...a,
        phase: `terminal`,
        reason: `timeout`,
        timeout_count: o
      } : {
        ...a,
        phase: `armed`,
        timeout_count: o,
        cooldown_until: r + Util_218_lc
      };
      let c = new Map(i);
      return c.set(n, s), {
        agent_records_: new Map(e.agent_records_).set(t, c)
      };
    });
  },
  CoolDownElapsedAgent_(e, n, r) {
    let i = t().agent_records_.get(e)?.get(n);
    return i === void 0 || r >= i.cooldown_until;
  },
  RemoveAgentSession_(t) {
    e(e => {
      if (!e.agent_records_.has(t) && !e.agent_prepend_seq_.has(t) && !e.agent_ev_floors_.has(t) && !e.agent_from_archive_.has(t) && !e.partition_arming_.has(t)) return e;
      let n = new Map(e.agent_records_);
      n.delete(t);
      let r = new Map(e.agent_prepend_seq_);
      r.delete(t);
      let i = new Map(e.agent_ev_floors_);
      i.delete(t);
      let a = new Map(e.agent_from_archive_);
      a.delete(t);
      let o = new Map(e.partition_arming_);
      return o.delete(t), {
        agent_records_: n,
        agent_prepend_seq_: r,
        agent_ev_floors_: i,
        agent_from_archive_: a,
        partition_arming_: o
      };
    });
  },
  RemoveSession(t) {
    e(e => {
      if (!e.records_.has(t) && !e.prepend_seq_.has(t) && !e.agent_records_.has(t) && !e.agent_prepend_seq_.has(t) && !e.agent_ev_floors_.has(t) && !e.agent_from_archive_.has(t) && !e.partition_arming_.has(t)) return e;
      let n = new Map(e.records_);
      n.delete(t);
      let r = new Map(e.prepend_seq_);
      r.delete(t);
      let i = new Map(e.agent_records_);
      i.delete(t);
      let a = new Map(e.agent_prepend_seq_);
      a.delete(t);
      let o = new Map(e.agent_ev_floors_);
      o.delete(t);
      let s = new Map(e.agent_from_archive_);
      s.delete(t);
      let c = new Map(e.partition_arming_);
      return c.delete(t), {
        records_: n,
        prepend_seq_: r,
        agent_records_: i,
        agent_prepend_seq_: a,
        agent_ev_floors_: o,
        agent_from_archive_: s,
        partition_arming_: c
      };
    });
  },
  MarkAgentFromArchive(t, n) {
    e(e => {
      let r = e.agent_from_archive_.get(t);
      if (r?.has(n)) return e;
      let i = new Set(r);
      return i.add(n), {
        agent_from_archive_: new Map(e.agent_from_archive_).set(t, i)
      };
    });
  },
  ClearAgentFromArchive(t, n) {
    e(e => {
      let r = e.agent_from_archive_.get(t);
      if (!r?.has(n)) return e;
      let i = new Set(r);
      i.delete(n);
      let a = new Map(e.agent_from_archive_);
      return i.size === 0 ? a.delete(t) : a.set(t, i), {
        agent_from_archive_: a
      };
    });
  }
}));

// ── VariableDeclaration · useModelsStore
export var useModelsStore = CreateStore_(e => ({
  models: [],
  fetchedAt: null,
  SetModels(t, n) {
    e({
      models: (Array.isArray(t) ? t : []).map(Helper_233_el),
      fetchedAt: n ?? Date.now()
    });
  }
}));

// ── VariableDeclaration · useSetProvidersStore
export var useSetProvidersStore = CreateStore_(e => ({
  providers: [],
  SetProviders(t) {
    e({
      providers: t
    });
  }
}));

// ── FunctionDeclaration · Helper_237_il
export function Helper_237_il(e, t) {
  let n = useModelsStore.getState().models;
  if (!t) return n;
  let r = n.filter(e => e.provider === t);
  return r.length > 0 ? r : n;
}

// ── FunctionDeclaration · Helper_258_fu
export function Helper_258_fu() {
  let e = useAuthStore.getState().device.rejection || `unauthorized`;
  Util_256_uu ? Util_256_uu({
    status: `error`,
    error: e
  }) : useAuthStore.setState(t => {
    let n = t.device.status;
    return n !== `started` && n !== `pending` && n !== `completed` ? t : {
      device: {
        ...t.device,
        status: `error`,
        error: e
      }
    };
  });
}

// ── FunctionDeclaration · Helper_260_u
function Helper_260_u() {
  Set_Util_259_pu(null), Util_259_hu ? Set_Util_259_pu(setTimeout(Helper_260_u, Util_259_gu)) : Util_259_mu >= Util_256_nu ? useAuthStore.setState(e => {
    let t = e.device.status;
    return t !== `started` && t !== `pending` ? e : {
      device: {
        ...e.device,
        status: `error`,
        rejection: `login_unavailable`
      }
    };
  }) : (Set_Util_259_mu(Util_259_mu + 1), useAuthStore.getState().StartDeviceLogin());
}

// ── FunctionDeclaration · Helper_261_vu
export function Helper_261_vu(e) {
  Util_259_pu !== null && clearTimeout(Util_259_pu), Set_Util_259_pu(setTimeout(Helper_260_u, e));
}

// ── FunctionDeclaration · Helper_263_bu
export function Helper_263_bu(e) {
  useAuthStore.setState(t => ({
    device: {
      ...t.device,
      rejection: e
    }
  }));
}

// ── FunctionDeclaration · Helper_265_Su
export async function Helper_265_Su() {
  await useAuthStore.getState().LoadStatus({
    force: !0
  }), await useAuthGateStore.getState().Refresh();
  let e = useAuthGateStore.getState().state === `authed`;
  return e && Helper_252_wl(), e;
}

// ── FunctionDeclaration · ApiRelayCanonModels_
async function ApiRelayCanonModels_() {
  try {
    let e = await ApiFetch(`/api/relay/canon/models`);
    if (!e.ok) {
      if (e.status === 401) {
        let t = await e.json().catch(() => null);
        t?.error?.code === `KEY_INVALID` && useAuthStore.setState({
          key_needs_reverify: !0
        }), t?.error?.code === `LOCAL_TOKEN_INVALID` && useAuthStore.setState({
          local_needs_reapply: !0
        });
      }
      return {
        models: []
      };
    }
    let t = await e.json();
    return !t || t.ok !== !0 || !Array.isArray(t.models) ? {
      models: []
    } : {
      models: t.models
    };
  } catch {
    return {
      models: []
    };
  }
}

// ── FunctionDeclaration · Helper_271_nd
export async function Helper_271_nd(e = {}) {
  let t = useModelsStore.getState(),
    n = Date.now();
  if (!e.force && t.fetchedAt !== null && n - t.fetchedAt < Util_270_ed) return {
    models: t.models
  };
  let r = `canon-models`,
    i = Util_270_td.get(r);
  if (i) return i;
  let a = (async () => {
    try {
      let {
        models: e
      } = await ApiRelayCanonModels_();
      return e.length > 0 && useModelsStore.getState().SetModels(e, Date.now()), {
        models: e
      };
    } finally {
      Util_270_td.delete(r);
    }
  })();
  return Util_270_td.set(r, a), a;
}

// ── VariableDeclaration · usePaneLayoutStore, useAgentsStore
export var usePaneLayoutStore = CreateStore_((e, t) => ({
    root: null,
    focused_pane_id: null,
    pinned_sessions_: new Set(),
    saved_layout_: null,
    fullscreen_return_layout_: null,
    SetSinglePane(t) {
      let n = {
        type: `leaf`,
        id: Helper_290_xd(),
        session_id: t
      };
      e({
        root: n,
        focused_pane_id: n.id,
        saved_layout_: null,
        fullscreen_return_layout_: null
      });
    },
    OpenFullscreenSession(n) {
      let {
          root: r,
          focused_pane_id: i,
          pinned_sessions_: a,
          fullscreen_return_layout_: o
        } = t(),
        s = o ?? (r && r.type === `split` ? {
          root: r,
          focused_pane_id: i,
          pinned_sessions: a
        } : null),
        c = {
          type: `leaf`,
          id: Helper_290_xd(),
          session_id: n
        };
      e({
        root: c,
        focused_pane_id: c.id,
        fullscreen_return_layout_: s
      });
    },
    RestoreFullscreenReturnLayoutForSession(n, r) {
      let {
        fullscreen_return_layout_: i
      } = t();
      if (!i?.root || !Helper_278_ld(i.root, n)) return !1;
      let a = i.root;
      if (r) {
        let e = Helper_279_ud(a).filter(e => !r.has(e));
        for (let t of e) {
          if (!a) return !1;
          a = Helper_274_ad(a, t);
        }
        if (!(a = Helper_273_id(a)) || !Helper_278_ld(a, n)) return !1;
      }
      if (!a) return !1;
      let o = Helper_281_fd(a, n),
        s = i.pinned_sessions;
      if (r) {
        let e = new Set();
        for (let t of s) r.has(t) && e.add(t);
        s = e;
      }
      return e({
        root: a,
        focused_pane_id: o ?? i.focused_pane_id,
        pinned_sessions_: s,
        fullscreen_return_layout_: null
      }), !0;
    },
    SplitPane(n, r, i, a) {
      let {
        root: o
      } = t();
      if (!o || Helper_272_rd(o) >= 4 || Helper_278_ld(o, r)) return;
      let s = {
        type: `leaf`,
        id: Helper_290_xd(),
        session_id: r
      };
      e({
        root: Helper_275_od(o, n, s, i, a),
        focused_pane_id: s.id,
        fullscreen_return_layout_: null
      });
    },
    RemovePane(n) {
      let {
        root: r,
        focused_pane_id: i,
        pinned_sessions_: a
      } = t();
      if (!r) return;
      let o = Helper_273_id(Helper_274_ad(r, n)),
        s = new Set(a);
      if (s.delete(n), o === null) e({
        root: null,
        focused_pane_id: null,
        pinned_sessions_: s,
        fullscreen_return_layout_: null
      });else {
        let t = Helper_276_sd(o),
          n = i;
        i && !Helper_280_dd(t, i) && (n = Helper_288_yd(t)), e({
          root: t,
          focused_pane_id: n,
          pinned_sessions_: s,
          fullscreen_return_layout_: null
        });
      }
    },
    SetRatio(n, r) {
      let {
        root: i
      } = t();
      i && e({
        root: Helper_277_cd(i, n, Math.max(.2, Math.min(.8, r)))
      });
    },
    SetFocus(t) {
      e({
        focused_pane_id: t
      });
    },
    CanAddPane() {
      let {
        root: e
      } = t();
      return !e || Helper_272_rd(e) < 4;
    },
    HasSession(e) {
      let {
        root: n
      } = t();
      return n ? Helper_278_ld(n, e) : !1;
    },
    GetSessionIds() {
      let {
        root: e
      } = t();
      return e ? Helper_279_ud(e) : [];
    },
    FocusSession(n) {
      let {
        root: r
      } = t();
      if (!r) return !1;
      let i = Helper_281_fd(r, n);
      return i ? (e({
        focused_pane_id: i
      }), !0) : !1;
    },
    SwitchFocusedPane(n) {
      let {
        root: r,
        focused_pane_id: i,
        pinned_sessions_: a
      } = t();
      if (!r || Helper_278_ld(r, n)) return;
      let o = i || Helper_288_yd(r),
        s = Helper_287_vd(r, o),
        c = Helper_285_gd(r, o, n);
      if (s && a.has(s.session_id)) {
        let t = new Set(a);
        t.delete(s.session_id), e({
          root: c,
          pinned_sessions_: t,
          fullscreen_return_layout_: null
        });
      } else e({
        root: c,
        fullscreen_return_layout_: null
      });
    },
    ReplaceSessionById(n, r) {
      let {
        root: i,
        pinned_sessions_: a
      } = t();
      if (!i || n === r) return;
      let o = Helper_286_d(i, n, r);
      if (o === i) return;
      let s = a;
      if (a.has(n)) {
        let e = new Set(a);
        e.delete(n), e.add(r), s = e;
      }
      e({
        root: o,
        pinned_sessions_: s
      });
    },
    PinSession(n) {
      let r = new Set(t().pinned_sessions_);
      r.add(n), e({
        pinned_sessions_: r
      });
    },
    UnpinSession(n) {
      let r = new Set(t().pinned_sessions_);
      r.delete(n), e({
        pinned_sessions_: r
      });
    },
    IsPinned(e) {
      return t().pinned_sessions_.has(e);
    },
    IsTeamViewActive() {
      return t().saved_layout_ !== null;
    },
    EnterTeamView(n, r) {
      let {
          root: i,
          focused_pane_id: a,
          pinned_sessions_: o,
          saved_layout_: s
        } = t(),
        c = s ?? {
          root: i,
          focused_pane_id: a,
          pinned_sessions: o
        },
        l = {
          type: `leaf`,
          id: Helper_290_xd(),
          session_id: n
        },
        u = r.slice(0, 3).map(e => ({
          type: `leaf`,
          id: Helper_290_xd(),
          session_id: e
        })),
        d,
        f;
      if (u.length === 0) d = l, f = l.id;else {
        let e = u[u.length - 1];
        for (let t = u.length - 2; t >= 0; t--) e = {
          type: `split`,
          id: Helper_290_xd(),
          direction: `vertical`,
          ratio: 1 / (u.length - t),
          children: [u[t], e]
        };
        d = {
          type: `split`,
          id: Helper_290_xd(),
          direction: `horizontal`,
          ratio: .5,
          children: [l, e]
        }, f = l.id;
      }
      let p = new Set(o);
      for (let e of Helper_279_ud(d)) p.add(e);
      e({
        root: d,
        focused_pane_id: f,
        saved_layout_: c,
        pinned_sessions_: p,
        fullscreen_return_layout_: null
      });
    },
    ExitTeamView() {
      let {
        saved_layout_: n
      } = t();
      n && e({
        root: n.root,
        focused_pane_id: n.focused_pane_id,
        pinned_sessions_: n.pinned_sessions,
        saved_layout_: null,
        fullscreen_return_layout_: null
      });
    }
  })),
  useAgentsStore = CreateStore_((e, t) => ({
    agents: [],
    loading: !1,
    fetch_error: !1,
    selected_agent: ``,
    selected_agent_source_workspace: void 0,
    selected_agent_def_cache: void 0,
    last_agent_error: null,
    SetSelectedAgentWithSource(t, n, r) {
      e({
        selected_agent: t,
        selected_agent_source_workspace: n,
        selected_agent_def_cache: r
      });
    },
    ClearSelectedAgent() {
      e({
        selected_agent: ``,
        selected_agent_source_workspace: void 0,
        selected_agent_def_cache: void 0
      });
    },
    SetAgentError(t, n, r) {
      e({
        last_agent_error: {
          code: t,
          agent_name: n,
          fallback_message: r
        }
      });
    },
    ClearAgentError() {
      e({
        last_agent_error: null
      });
    },
    async FetchAgents() {
      e({
        loading: !0,
        fetch_error: !1
      });
      try {
        let n = await ApiFetch(`/api/agents`);
        if (!n.ok) throw Error(`HTTP ${n.status}`);
        let r = Helper_170_so({
          agents: (await n.json()).agents || []
        });
        e({
          agents: r,
          loading: !1,
          fetch_error: !1
        });
        let {
          selected_agent: i
        } = t();
        if (i) {
          let t = r.find(e => e.name === i);
          t && e({
            selected_agent_def_cache: t
          });
        }
      } catch {
        e({
          loading: !1,
          fetch_error: !0
        });
      }
    },
    async RefreshAgents() {
      try {
        await ApiFetch(`/api/agents/refresh`, {
          method: `POST`
        });
      } catch {}
      let {
        FetchAgents: e
      } = useAgentsStore.getState();
      await e();
    }
  }));

// ── VariableDeclaration · useTeamsStore
export var useTeamsStore = CreateStore_((e, t) => ({
    teams: [],
    active_team_id: null,
    tasks_by_team: {},
    SetTeams(t) {
      e({
        teams: t
      });
    },
    ApplyTeamCreated(t) {
      e(e => ({
        teams: Helper_350_Cm(e.teams, t)
      }));
    },
    ApplyTeamDissolved(t) {
      e(e => ({
        teams: e.teams.map(e => e.id === t ? {
          ...e,
          status: `dissolved`,
          dissolved_at: Date.now()
        } : e),
        active_team_id: e.active_team_id === t ? null : e.active_team_id
      }));
    },
    ApplyMemberAdded(t, n) {
      e(e => ({
        teams: e.teams.map(e => e.id !== t || (e.member_sessions || []).some(e => e.agent_id === n.agent_id) ? e : {
          ...e,
          member_sessions: [...(e.member_sessions || []), n]
        })
      }));
    },
    ApplyLeadChanged(t, n, r) {
      e(e => ({
        teams: e.teams.map(e => {
          if (e.id !== t) return e;
          let i = (e.member_sessions || []).find(e => e.agent_id === n);
          return {
            ...e,
            lead_agent_id: n,
            lead_session_id: r,
            lead_agent_name: i ? i.agent_name : e.lead_agent_name
          };
        })
      }));
    },
    ApplyMetaChanged(t, n) {
      e(e => ({
        teams: e.teams.map(e => e.id === t ? {
          ...e,
          ...n
        } : e)
      }));
    },
    SetTeamTasks(t, n) {
      e(e => ({
        tasks_by_team: {
          ...e.tasks_by_team,
          [t]: n
        }
      }));
    },
    ApplyTaskUpdated(t, n) {
      e(e => {
        let r = e.tasks_by_team[t] || [],
          i = r.findIndex(e => e.id === n.id),
          a = i < 0 ? [...r, n] : r.map((e, t) => t === i ? n : e);
        return {
          tasks_by_team: {
            ...e.tasks_by_team,
            [t]: a
          }
        };
      });
    },
    ApplyTaskRemoved(t, n) {
      e(e => {
        let r = e.tasks_by_team[t];
        return r ? {
          tasks_by_team: {
            ...e.tasks_by_team,
            [t]: r.filter(e => e.id !== n)
          }
        } : e;
      });
    },
    SetActiveTeam(t) {
      t === null && usePaneLayoutStore.getState().ExitTeamView(), e({
        active_team_id: t
      });
    },
    OpenTeamInPanes(n) {
      let r = t().teams.find(e => e.id === n);
      if (!r) return;
      let i = (r.member_sessions || []).filter(e => e.session_id && e.session_id !== r.lead_session_id).map(e => e.session_id);
      usePaneLayoutStore.getState().EnterTeamView(r.lead_session_id, i), e({
        active_team_id: n
      });
    },
    CloseTeamView() {
      usePaneLayoutStore.getState().ExitTeamView(), e({
        active_team_id: null
      });
    },
    async FetchTeams() {
      let t = await ApiFetch(`/api/teams`);
      if (!t.ok) throw Error(`/api/teams ${t.status}`);
      e({
        teams: (await t.json()).teams || []
      });
    },
    async FetchTeamTasks(e) {
      let n = await ApiFetch(`/api/teams/${encodeURIComponent(e)}/tasks`);
      if (!n.ok) throw Error(`/api/teams/${e}/tasks ${n.status}`);
      let r = await n.json();
      t().SetTeamTasks(e, r.tasks || []);
    },
    CreateTeam(e) {
      useConnectionStore.getState().Send({
        type: `team-create`,
        name: e.name,
        workspace: e.workspace,
        lead_agent: e.lead_agent,
        members: e.members,
        ...(e.max_members ? {
          max_members: e.max_members
        } : {})
      });
    },
    async DissolveTeam(e) {
      let t = await ApiFetch(`/api/teams/${encodeURIComponent(e)}/dissolve`, {
        method: `POST`,
        headers: {
          "Content-Type": `application/json`
        },
        body: `{}`
      });
      if (!t.ok) throw Error(`dissolve ${e}: ${t.status}`);
    },
    async ReassignLead(e, n) {
      let r = t().teams.find(t => t.id === e)?.team_token;
      if (!r) {
        let t = await ApiFetch(`/api/teams/${encodeURIComponent(e)}`);
        if (!t.ok) throw Error(`team ${e} not found`);
        if (!(r = (await t.json()).team?.team_token)) throw Error(`team_token unavailable`);
      }
      let i = await ApiFetch(`/api/teams/${encodeURIComponent(e)}/reassign-lead`, {
        method: `POST`,
        headers: {
          "Content-Type": `application/json`,
          "X-SessionDae-Team-Token": r
        },
        body: JSON.stringify({
          new_lead_agent_id: n
        })
      });
      if (!i.ok) {
        let t = await i.text().catch(() => ``);
        throw Error(`reassign-lead ${e}: ${i.status} ${t}`);
      }
    },
    CreateTask(e, t) {
      useConnectionStore.getState().Send({
        type: `team-task-create`,
        team_id: e,
        title: t.title,
        ...(t.description === void 0 ? {} : {
          description: t.description
        }),
        ...(t.assigned_to === void 0 ? {} : {
          assigned_to: t.assigned_to
        }),
        ...(t.dependencies ? {
          dependencies: t.dependencies
        } : {})
      });
    }
  }));

// ── FunctionDeclaration · Helper_438_nv
export function Helper_438_nv(e, t) {
  return typeof t != `string` || t === `` || !e || typeof e.type != `string` || !e.type.startsWith(`image/`) ? !1 : Helper_426_f0(useModelsStore.getState().models, t) === `no`;
}

// ── FunctionDeclaration · Helper_456_ny
export function Helper_456_ny(e) {
  return useSessionStore.getState().sessions.find(t => t.id === e) ?? null;
}

// ── ExpressionStatement · (无)
typeof document < `u` && document.addEventListener(`visibilitychange`, () => useInterruptStore.getState().Tick_()), typeof window < `u` && window.addEventListener(`focus`, () => useInterruptStore.getState().Tick_());

// ── FunctionDeclaration · Helper_470_Ey
function Helper_470_Ey(e, t = !0) {
  let n = Util_469_Ty.queues.get(e);
  if (Util_469_Ty.queues.delete(e), Util_469_Ty.scheduled.delete(e), Util_469_Ty.handle.delete(e), !n || n.length === 0) return;
  Nodes_214_B.getState().AppendEvents(e, n);
  let r = Store_220_dc.getState().agent_from_archive_.get(e);
  if (r) {
    let t = new Set();
    for (let e of n) e.agent_id != null && r.has(e.agent_id) && t.add(e.agent_id);
    for (let n of t) Store_220_dc.getState().ClearAgentFromArchive(e, n);
  }
  t && n.some(e => e.type === `system` && e.metadata?.input_restore != null) && Helper_475_a2(e);
}

// ── FunctionDeclaration · Helper_471_e2
export function Helper_471_e2(e) {
  if (!Util_469_Ty.scheduled.has(e)) {
    if (Util_469_Ty.scheduled.add(e), Util_469_wy.is_visible()) {
      let t = Util_469_wy.schedule_raf(() => Helper_470_Ey(e));
      Util_469_Ty.handle.set(e, {
        kind: `raf`,
        handle: t
      });
    } else {
      let t = Util_469_wy.schedule_timer(() => Helper_470_Ey(e), Util_469_Cy);
      Util_469_Ty.handle.set(e, {
        kind: `timer`,
        handle: t
      });
    }
  }
}

// ── FunctionDeclaration · Helper_475_a2
export function Helper_475_a2(e) {
  let t = Nodes_214_B.getState();
  if (t.snapshot_pending_.get(e) || Util_474_r2.has(e)) return;
  let n = Helper_450_v(Helper_215_ac(e));
  n == null || Composer_448_hv.Has(e, n.key) || (Composer_448_hv.Add(e, n.key), n.superseded || RestoreApplied_fv.Get(e) !== `` || (RestoreApplied_fv.Set(e, n.text), t.BumpInputRestoreSeq_(e)));
}

// ── FunctionDeclaration · Helper_476_o2
export function Helper_476_o2(e, t) {
  Helper_473_n2(e), Helper_470_Ey(e, !1), Nodes_214_B.getState().EndSnapshotPending(e), t || Util_474_r2.add(e), Helper_475_a2(e);
}

// ── FunctionDeclaration · Helper_477_s2
export function Helper_477_s2(e) {
  Helper_473_n2(e), Helper_470_Ey(e, !1);
}

// ── FunctionDeclaration · Helper_478_c2
function Helper_478_c2() {
  for (let e of Array.from(Util_469_Ty.queues.keys())) Helper_473_n2(e), Helper_470_Ey(e);
}

// ── FunctionDeclaration · Helper_479_l2
export function Helper_479_l2(e) {
  let t = useInterruptStore.getState();
  for (let n of Object.keys(t.intents)) t.Reconcile_(n, e);
}

// ── VariableDeclaration · Helper_480_u2
function Helper_480_u2() {}

// ── VariableDeclaration · Connection_480_d2, Connection_480_f2
export var Connection_480_d2 = null,
  Connection_480_f2 = function (e) {
    let t = e.now_ms ?? (() => Date.now()),
      n = e.set_timer ?? ((e, t) => setTimeout(e, t)),
      r = e.clear_timer ?? (e => clearTimeout(e)),
      i = [],
      a = new Map(),
      o = null;
    function s() {
      e.on_change?.(i.length, i.length >= 64);
    }
    function c() {
      o !== null && (r(o), o = null);
    }
    function l() {
      c();
      let e = null;
      for (let t of i) {
        if (t.sent_at === null) continue;
        let n = t.sent_at + t.wait_ms;
        (e === null || n < e) && (e = n);
      }
      if (e === null) return;
      let r = n(() => {
        if (o === r) {
          o = null;
          for (let e of i) e.sent_at !== null && (e.sent_at = null, e.wait_ms = Math.min(SendInput_yv, e.wait_ms * 2));
          u();
        }
      }, Math.max(0, e - t()));
      o = r;
    }
    function u() {
      let n = 0;
      for (let r of i) {
        if (r.sent_at !== null) {
          n++;
          continue;
        }
        if (n >= 16) break;
        let i = !1;
        try {
          i = e.send(r.msg) === !0;
        } catch {
          i = !1;
        }
        if (!i) break;
        r.sent_at = t(), n++;
      }
      l();
    }
    return {
      Enqueue_(t) {
        if (i.length >= 64) return s(), `full`;
        let n = t.session_id,
          r = (a.get(n) ?? 0) + 1;
        return a.set(n, r), i.push({
          msg: {
            ...t,
            client_id: e.client_id,
            seq: r
          },
          sent_at: null,
          wait_ms: SendInput_vv
        }), s(), u(), `queued`;
      },
      Flush_: u,
      OnAck_(t) {
        if (typeof t != `object` || !t) return `ignored`;
        let n = t;
        if (n.type !== `input-ack` || n.client_id !== e.client_id || typeof n.session_id != `string` || typeof n.seq != `number`) return `ignored`;
        let r = i.findIndex(e => e.msg.session_id === n.session_id && e.msg.seq === n.seq);
        return r < 0 ? `ignored` : typeof n.stage == `string` && n.stage !== `` || n.ok === !1 && n.final === !0 ? (i.splice(r, 1), s(), u(), `removed`) : n.ok === !1 ? `kept` : `ignored`;
      },
      LinkDown_() {
        c();
        for (let e of i) e.sent_at = null, e.wait_ms = SendInput_vv;
      },
      Clear_() {
        c(), i.length = 0, s();
      },
      TakePending_() {
        let e = i.map(e => e.msg);
        return i.length = 0, c(), s(), e;
      },
      PendingCount_: () => i.length,
      IsFull_: () => i.length >= 64
    };
  }({
    client_id: typeof crypto < `u` && typeof crypto.randomUUID == `function` ? crypto.randomUUID() : `c${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
    send: e => {
      let t = useConnectionStore.getState(),
        {
          ws: n
        } = t;
      if (!n || n.readyState !== WebSocket.OPEN || t.awaiting_hello || t.node_gate || Helper_485_g2(t)) return !1;
      try {
        return n.send(JSON.stringify(e)), !0;
      } catch {
        return !1;
      }
    },
    on_change: (e, t) => Helper_480_u2(e, t)
  });

// ── FunctionDeclaration · Helper_481_p2
function Helper_481_p2(e) {
  return Connection_480_f2.OnAck_(e);
}

// ── ExpressionStatement · (无)
typeof globalThis.addEventListener == `function` && globalThis.addEventListener(`pagehide`, function () {
  useConnectionStore.getState().ReturnPendingInputsToDrafts();
});

// ── FunctionDeclaration · Helper_485_g2
export function Helper_485_g2(e) {
  return e.link ? e.link_unusable : e.offline;
}

// ── FunctionDeclaration · Helper_486_2
export function Helper_486_2() {
  let e = useConnectionStore.getState();
  return !e.awaiting_hello && !e.node_gate && !Helper_485_g2(e) && e.ws?.readyState === 1;
}

// ── FunctionDeclaration · Helper_487_v2
export function Helper_487_v2() {
  let e = useConnectionStore.getState();
  return e.status === `connected` && !e.input_queue_full && Helper_486_2();
}

// ── FunctionDeclaration · Helper_488_y2
export function Helper_488_y2() {
  Helper_128_li(useSessionStore.getState().sessions, useConnectionStore.getState().Send, void 0, Helper_486_2());
}

// ── FunctionDeclaration · Helper_493_E2
export function Helper_493_E2(e) {
  let t = e.request_id;
  if (typeof t != `string` || t.length === 0) return !1;
  let n = Helper_491_w2(e.session_id, e.agent_id),
    r = Util_490_C2.get(n);
  if (r === void 0) return !1;
  if (r === t) return Util_490_C2.delete(n), !1;
  let i = Store_220_dc.getState();
  return typeof e.agent_id == `string` && e.agent_id !== `` ? i.AgentRecord(e.session_id, e.agent_id)?.phase === `in-flight` : i.records_.get(e.session_id)?.phase === `in-flight`;
}

// ── FunctionDeclaration · Helper_495_t4
export function Helper_495_t4(e) {
  let t = useSessionStore.getState(),
    n = t.sessions.find(t => t.id === e.child_id);
  if (!n) return;
  let r = n.dispatchMeta;
  e.kind === `auq_pending` ? t.UpdateSession(e.child_id, {
    dispatchMeta: {
      origin: `dispatch`,
      auqAutoReply: r?.auqAutoReply ?? !0,
      auqDeadlineAt: e.at + 12e4,
      lastEventAt: e.at
    }
  }) : e.kind === `auq_resolved` ? t.UpdateSession(e.child_id, {
    dispatchMeta: {
      origin: `dispatch`,
      auqAutoReply: r?.auqAutoReply ?? !0,
      auqDeadlineAt: null,
      lastEventAt: e.at
    }
  }) : t.UpdateSession(e.child_id, {
    dispatchMeta: {
      origin: `dispatch`,
      auqAutoReply: r?.auqAutoReply ?? !0,
      auqDeadlineAt: r?.auqDeadlineAt ?? null,
      lastEventAt: e.at
    }
  });
}

// ── FunctionDeclaration · Helper_496_n4
function Helper_496_n4(e, t) {
  for (let t of e.values()) clearTimeout(t);
  e.clear(), useSessionStore.getState().ClearAllSnapshotSeqs();
  let n = Nodes_214_B.getState();
  for (let e of Array.from(n.snapshot_pending_.keys())) Helper_476_o2(e, !0);
  t.clear();
}

// ── FunctionDeclaration · ClientInterests_2
export function ClientInterests_2() {
  let {
    ws: e,
    session_filter_supported: t,
    awaiting_hello: n,
    node_gate: r
  } = useConnectionStore.getState();
  if (n || r || Helper_485_g2(useConnectionStore.getState()) || !e || e.readyState !== WebSocket.OPEN || !t) return;
  let i = usePaneLayoutStore.getState().GetSessionIds(),
    a = Array.from(new Set([...i, ...Helper_121_ni()])).slice(0, 64);
  e.send(JSON.stringify({
    type: `client-interests`,
    sessions: a
  })), Helper_466_y(new Set(a));
}

// ── VariableDeclaration · useConnectionStore
export var useConnectionStore = CreateStore_((e, t) => {
  let n = 0,
    r = 0,
    i = 0,
    a = !1,
    o = null,
    s,
    c,
    l,
    u;
  function d() {
    i++, s?.(), s = void 0, c?.(), c = void 0, SetRemoteNodeOrigin_(), o?.abort(), o = null, clearTimeout(l), clearTimeout(u), m && clearTimeout(m), m = null;
  }
  function f() {
    let t = useNodesStore.getState(),
      n = t.current_node_id;
    if (!n || v || o) return;
    let r = i,
      s = useAuthGateStore.getState().email;
    o = new AbortController();
    let c = AbortSignal.any([o.signal, AbortSignal.timeout(1e4)]);
    e({
      node_gate: `checking`,
      status: `disconnected`
    }), g(), t.VerifyNode(n, c).then(t => {
      r !== i || v || useNodesStore.getState().current_node_id !== n || (o = null, s === useAuthGateStore.getState().email ? t === `unknown` ? m = setTimeout(f, p()) : t === `present` && !a ? (a = !0, T()) : e({
        node_gate: t === `identity` ? `identity` : `unavailable`
      }) : e({
        node_gate: `identity`
      }));
    });
  }
  function p() {
    return Math.min(3e4, Math.round(2e3 * 2 ** Math.min(5, n++) * (.8 + Math.random() * .4)));
  }
  let m = null,
    h = null;
  function g() {
    h && clearInterval(h), h = null;
  }
  function _() {
    h || typeof setInterval != `function` || (h = setInterval(() => e(e => ({
      down_ticks: e.down_ticks + 1
    })), 1e3));
  }
  let v = !1,
    y = new Map(),
    b = new Set();
  function x(e) {
    let t = y.get(e);
    t && (clearTimeout(t), y.delete(e));
  }
  function S(e) {
    m &&= (clearTimeout(m), null), m = setTimeout(() => {
      v || T();
    }, e);
  }
  function C() {
    if (useNodesStore.getState().current_node_id) {
      if (S(p()), typeof window < `u` && typeof document < `u`) {
        let e = i,
          n = () => {
            document.hidden || e !== i || v || t().ws || t().node_gate || T();
          };
        window.addEventListener(`online`, n), document.addEventListener(`visibilitychange`, n), c = () => {
          window.removeEventListener(`online`, n), document.removeEventListener(`visibilitychange`, n);
        };
      }
      e({
        status: `connecting`
      });
    } else n < Util_469_xy ? (n++, S(Math.min(1e3 * 2 ** n, 1e4)), e({
      status: `connecting`
    })) : S(3e4);
  }
  function w(e) {
    SessionList_(e, {
      get_session_store: () => useSessionStore.getState(),
      clear_snapshot_timeout: x,
      superseded_seen: b,
      switch_to_session: e => t().SwitchToSession(e),
      on_input_ack: Helper_481_p2
    });
  }
  function T() {
    let o = t().ws;
    if (o) {
      let e = o.readyState;
      if (e === WebSocket.CONNECTING || e === WebSocket.OPEN) return;
    }
    d();
    let c = i,
      p = !!useNodesStore.getState().current_node_id;
    Helper_482_m2();
    let m = performance.now(),
      h = BuildWsUrl_({
        mode: `local`
      }),
      x = new WebSocket(p ? `${h}?node_link=2` : h),
      S = !1;
    p && SetRemoteNodeOrigin_(() => {
      c === i && t().VerifyAccess();
    });
    let E = !1;
    e({
      status: `connecting`,
      ws: x,
      awaiting_hello: p,
      node_gate: null,
      offline: !1,
      link: null,
      link_unusable: !1
    }), p && (e({
      down_since: t().down_since ?? Date.now()
    }), _());
    function D() {
      if (!(E || c !== i)) {
        if (E = !0, clearTimeout(u), t().ws === x) {
          e({
            status: `connected`,
            awaiting_hello: !1,
            down_since: null
          }), g();
          try {
            useNodesStore.getState().RefreshNodes()?.catch?.(() => {});
          } catch {}
          p ? (console.debug(`[node-link] hello`, new Date().toISOString(), Math.round(performance.now() - m), n), l = setTimeout(() => {
            c === i && t().ws === x && (r = 0, p && (n = 0, a = !1));
          }, 3e4)) : n = 0, t().offline || O();
        } else x.close();
      }
    }
    function O() {
      if (c !== i || t().ws !== x || x.readyState !== WebSocket.OPEN) return;
      Helper_488_y2();
      let e = useSessionStore.getState().active_session_id;
      e && t().SwitchToSession(e);
      let n = usePaneLayoutStore.getState().GetSessionIds();
      for (let r of new Set([...n, ...Helper_121_ni()])) r !== e && t().SwitchToSession(r);
      e && x.send(JSON.stringify({
        type: `input-focus`,
        session_id: e
      })), useAgentsStore.getState().FetchAgents(), x.send(JSON.stringify({
        type: `team-list`
      })), x.send(JSON.stringify({
        type: `ui-prefs-get`
      })), x.send(JSON.stringify({
        type: `update-status`
      })), ClientInterests_2(), function (e) {
        Set_Util_467_vy(e);
      }(e => {
        ClientInterests_2(), t().SwitchToSession(e);
      }), Set_Util_462_fy(Util_462_fy || setInterval(Helper_468_yy, Util_462_uy)), Connection_480_f2.Flush_();
    }
    function k() {
      Helper_115_Cr(), Helper_463_my(), Helper_496_n4(y, b), Connection_480_f2.LinkDown_();
    }
    function A(n) {
      let r = t(),
        i = Helper_485_g2(r),
        a = !(n && n.browser_webai.state === `up` && n.webai_relay.state === `up` && n.relay_node.state === `up`),
        o = n.relay_node.state === `down`;
      r.link && JSON.stringify(r.link) === JSON.stringify(n) && r.offline === o && r.link_unusable === a || (e({
        link: n,
        offline: o,
        link_unusable: a
      }), a ? i || k() : i && O());
    }
    x.onopen = () => {
      S = !0, t().ws === x ? p ? u = setTimeout(() => {
        c === i && !E && x.close(4e3, `hello timeout`);
      }, 12e3) : D() : x.close();
    }, x.onmessage = n => {
      if (t().ws === x && c === i) {
        if (!E && p) {
          try {
            let r = JSON.parse(n.data);
            if (r?.type !== `server-hello` || typeof r.version != `string` || !r.version) return;
            r.node_offline === !0 && e({
              offline: !0
            }), r.link_presence === !0 && (s = ClientInterests_(x, () => c === i && t().ws === x));
          } catch {
            return;
          }
          w(n), D();
        } else {
          if (p && typeof n.data == `string` && (n.data.length < 160 || n.data.startsWith(`{"type":"link-state"`))) try {
            let r = JSON.parse(n.data);
            if (r?.type === `link-state` && r.machine_id === useNodesStore.getState().current_node_id) {
              let e = Helper_453_Tv(r);
              e && A(e);
              return;
            }
            if (r.type === `node-link-state` && typeof r.offline == `boolean`) {
              if (t().link) {
                r.offline && !t().link_unusable && (e({
                  link: null,
                  offline: !0,
                  link_unusable: !0
                }), k());
                return;
              }
              if (t().offline === r.offline) return;
              e({
                offline: r.offline
              }), r.offline ? k() : O();
              return;
            }
          } catch {}
          w(n);
        }
      }
    }, x.onclose = n => {
      if (t().ws !== x) return;
      s?.(), s = void 0, Helper_115_Cr(), SetRemoteNodeOrigin_(), clearTimeout(l), clearTimeout(u), p && console.debug(`[node-link] close`, new Date().toISOString(), n?.code, Math.round(performance.now() - m), E);
      let a = t().link;
      e({
        status: `disconnected`,
        ws: null,
        awaiting_hello: !1,
        offline: a ? a.relay_node.state === `down` : !1,
        link: a ? {
          ...a,
          browser_webai: {
            state: `down`,
            reason: null,
            rtt_ms: null
          }
        } : null,
        link_unusable: !0,
        down_since: t().down_since ?? Date.now()
      }), useInterruptStore.getState().OnDisconnect_(), Connection_480_f2.LinkDown_(), Helper_463_my(), Helper_478_c2(), Helper_496_n4(y, b), v || (_(), n?.code === 1012 && r < Util_469_Sy ? (r++, T()) : p && n?.code === 1008 ? (g(), [`forbidden`, `account_mismatch`].includes(n.reason) ? f() : n.reason === `unauthorized` ? (e({
        node_gate: `identity`
      }), useAuthGateStore.getState().Refresh()) : e({
        node_gate: n.reason === `identity_not_found` ? `identity` : `unavailable`
      })) : S ? C() : useAuthGateStore.getState().Refresh().then(() => {
        c === i && (useAuthGateStore.getState().state === `unauthed` ? (g(), t().ws === null && e({
          status: `disconnected`
        })) : v || t().ws === null && C());
      }));
    }, x.onerror = () => {
      t().ws === x && e({
        status: `disconnected`
      });
    };
  }
  return Helper_480_u2 = (t, n) => e({
    pending_input_count: t,
    input_queue_full: n
  }), {
    status: `disconnected`,
    ws: null,
    node_gate: null,
    awaiting_hello: !1,
    offline: !1,
    link: null,
    link_unusable: !1,
    down_since: null,
    down_ticks: 0,
    pending_input_count: 0,
    input_queue_full: !1,
    cli_backend_caps: null,
    session_filter_supported: !1,
    wake_on_send_supported: !1,
    VerifyAccess() {
      if (!useNodesStore.getState().current_node_id || t().node_gate || v) return;
      let n = t().ws;
      d(), e({
        ws: null,
        status: `disconnected`,
        awaiting_hello: !1
      }), n?.close(), Helper_463_my(), Helper_478_c2(), Helper_496_n4(y, b), useInterruptStore.getState().OnDisconnect_(), f();
    },
    Connect() {
      t().ws && t().ws.readyState <= 1 || (v = !1, n = 0, a = !1, r = 0, T());
    },
    Send(e) {
      let n = e.session_id;
      if (Helper_484_h2() && (e.type === `input` || e.type === `input-submit`) && typeof n == `string`) {
        Helper_482_m2(), Connection_480_f2.Enqueue_(e) === `full` && console.warn(`[ws] Send refused: the pending-input queue is full`, {
          type: e.type
        });
        return;
      }
      let {
        ws: r
      } = t();
      !t().awaiting_hello && !t().node_gate && (e.type === `history-request` || !Helper_485_g2(t())) && r && r.readyState === WebSocket.OPEN ? r.send(JSON.stringify(HistoryRequest_(e))) : console.warn(`[ws] Send dropped: ws not OPEN`, {
        type: e.type,
        readyState: r?.readyState
      });
    },
    SwitchToSession(e) {
      let {
        ws: n
      } = t();
      if (Nodes_214_B.getState().BeginSnapshot(e), t().awaiting_hello || t().node_gate || Helper_485_g2(t()) || !n || n.readyState !== WebSocket.OPEN) Helper_476_o2(e, !0);else {
        {
          let t = e,
            n = y.get(t);
          n && clearTimeout(n), y.set(t, setTimeout(() => {
            y.delete(t), Helper_476_o2(t, !1);
          }, Util_469_by));
        }
        try {
          n.send(JSON.stringify({
            type: `session-switch`,
            session_id: e
          }));
        } catch {
          x(e), Helper_476_o2(e, !0);
        }
        ClientInterests_2();
      }
    },
    Disconnect({
      redial: n = !1
    } = {}) {
      d(), v = !0;
      let {
        ws: r
      } = t();
      e({
        status: `disconnected`,
        ws: null,
        node_gate: null,
        awaiting_hello: !1,
        offline: !1,
        link: null,
        link_unusable: !1,
        down_since: n ? t().down_since : null
      }), n || g(), r && r.close(), Helper_463_my(), Helper_478_c2(), Helper_496_n4(y, b), useInterruptStore.getState().OnDisconnect_(), t().ReturnPendingInputsToDrafts();
    },
    ResendPendingInputs() {
      Helper_482_m2(), Connection_480_f2.Flush_();
    },
    ReturnPendingInputsToDrafts() {
      let e = new Set(useSessionStore.getState().sessions.map(e => e.id)),
        t = new Set();
      for (let n of Connection_480_f2.TakePending_()) {
        if (n.type !== `input-submit` || typeof n.text != `string` || n.text === `` || !e.has(n.session_id)) continue;
        let r = RestoreApplied_fv.Get(n.session_id);
        RestoreApplied_fv.Set(n.session_id, r === `` ? n.text : `${r}
${n.text}`), t.add(n.session_id);
      }
      for (let e of t) Nodes_214_B.getState().BumpInputRestoreSeq_(e);
    }
  };
});

// ── ExpressionStatement · (无)
usePaneLayoutStore.subscribe(ClientInterests_2), SessionMapStore_.subscribe((e, t) => {
  Helper_121_ni(e).join() !== Helper_121_ni(t).join() && ClientInterests_2();
}), function (e) {
  let t = Util_455_ey;
  return Set_Util_455_ey({
    ...Util_455_ey,
    ...e
  }), t;
}({
  send: e => useConnectionStore.getState().Send(e),
  is_open: () => useConnectionStore.getState().ws?.readyState === 1 && !useConnectionStore.getState().awaiting_hello && !Helper_485_g2(useConnectionStore.getState())
});

// ── FunctionDeclaration · RuntimeView
export function RuntimeView({
  workspace: e
}) {
  let t = useNodesStore(e => e.current_node_id),
    n = useConnectionStore(e => e.status);
  return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsxs(`span`, {
      className: `sessionDae-runtime`,
      title: t ?? `本机`,
      children: [jsxRuntime.jsx(WithNameView, {
        name: `screen`,
        size: 14
      }), t ? `远程` : `本机`, e && jsxRuntime.jsxs(`span`, {
        title: e,
        children: [jsxRuntime.jsx(WithNameView, {
          name: `folder`,
          size: 13
        }), e.split(`/`).filter(Boolean).pop() || e]
      })]
    }), jsxRuntime.jsx(`span`, {
      className: `sessionDae-online`,
      "data-connected": n === `connected`,
      children: n === `connected` ? `已连接` : n === `connecting` ? `连接中` : `已断开`
    })]
  });
}

// ── VariableDeclaration · Store_510_4, useOpenPreviewStore
export var Store_510_4 = 0,
  useOpenPreviewStore = CreateStore_(e => ({
    preview_name: null,
    raw_content: null,
    source_path: null,
    loading: !1,
    error: null,
    async OpenPreview(t) {
      let n = ++Store_510_4;
      e({
        preview_name: t,
        loading: !0,
        error: null,
        raw_content: null,
        source_path: null
      });
      try {
        let r = await ApiFetch(`/api/agent-file?name=${encodeURIComponent(t)}`);
        if (Store_510_4 !== n) return;
        if (!r.ok) {
          let t = `HTTP ${r.status}`;
          try {
            let e = await r.json();
            e?.error && (t = String(e.error));
          } catch {}
          e({
            loading: !1,
            error: t
          });
          return;
        }
        let i = await r.json();
        if (Store_510_4 !== n) return;
        e({
          preview_name: i.name ?? t,
          raw_content: i.raw ?? ``,
          source_path: i.source ?? null,
          loading: !1,
          error: null
        });
      } catch (t) {
        if (Store_510_4 !== n) return;
        e({
          loading: !1,
          error: t instanceof Error ? t.message : String(t)
        });
      }
    },
    ClosePreview() {
      ++Store_510_4, e({
        preview_name: null,
        raw_content: null,
        source_path: null,
        loading: !1,
        error: null
      });
    }
  }));

// ── VariableDeclaration · Teams_681_lS
export var Teams_681_lS = __export({
  OpenSessionInMain: () => Helper_682_uS
});

// ── FunctionDeclaration · Helper_682_uS
export function Helper_682_uS(e) {
  var t;
  useAssistantStore.getState().Close();
  let n = useSessionStore.getState().SetActiveSession,
    r = useConnectionStore.getState().Send,
    i = usePaneLayoutStore.getState(),
    a = new Set(useSessionStore.getState().sessions.map(e => e.id));
  i.RestoreFullscreenReturnLayoutForSession(e.id, a) || i.HasSession(e.id) ? (i.FocusSession(e.id), n(e.id), r({
    type: `input-focus`,
    session_id: e.id
  })) : (n(e.id), i.IsTeamViewActive() ? i.SetSinglePane(e.id) : i.OpenFullscreenSession(e.id), ((t = e.status) === `stopped` || t === `suspended`) && i.PinSession(e.id));
}

// ── FunctionDeclaration · WithAgentNameView
export function WithAgentNameView({
  agentName: e,
  agentModel: t
}) {
  let n = useAgentsStore(t => e ? t.agents.find(t => t.name === e)?.description ?? null : null);
  if (!e) return null;
  let r = t ? `${e} · ${t}` : e,
    i = n ? `${r}

${n}` : r;
  return jsxRuntime.jsx(`span`, {
    style: PurpleRgb_J.agent_tag,
    title: i,
    "aria-label": `Agent: ${e}`,
    children: `A`
  });
}

// ── FunctionDeclaration · DispatchBadge2
export function DispatchBadge2({
  count: e
}) {
  return e <= 0 ? null : jsxRuntime.jsxs(`span`, {
    className: `sessionDae-dispatch-badge`,
    style: {
      fontSize: 10,
      color: DESIGN_TOKENS.ink_muted_48,
      background: `rgba(var(--sessionDae-primary-rgb), 0.16)`,
      borderRadius: 8,
      padding: `0 5px`,
      marginLeft: 4,
      lineHeight: `16px`,
      display: `inline-flex`,
      alignItems: `center`,
      whiteSpace: `nowrap`
    },
    title: `${e} 个派生子会话进行中`,
    children: [jsxRuntime.jsx(Icon, {
      name: `arrow-up-right`,
      size: 10
    }), e]
  });
}

// ── FunctionDeclaration · UpdateInstallNowView
export function UpdateInstallNowView() {
  let e = useUpdateStore(e => e.state),
    t = useUpdateStore(e => e.version),
    n = useUpdateStore(e => e.staged_at),
    r = useUpdateStore(e => e.scanner_disabled),
    i = useUpdateStore(e => e.reject_reason),
    a = useUpdateStore(e => e.reject_seq),
    o = useUpdateStore(e => e.download_received),
    s = useUpdateStore(e => e.download_total),
    c = useUpdateStore(e => e.DismissApplied),
    l = useUpdateStore(e => e.TickBlockedDerivation),
    d = useConnectionStore(e => e.Send),
    f = useConnectionStore(e => e.status),
    [m, h] = React.useState(0),
    g = React.useRef(null);
  React.useEffect(() => {
    if (e !== `downloading`) {
      g.current = null, h(0);
      return;
    }
    let t = Date.now(),
      n = g.current;
    if (n && t > n.ts) {
      let e = o - n.received;
      if (e >= 0) {
        let r = (t - n.ts) / 1e3;
        h(r > 0 ? e / 1048576 / r : 0);
      }
    }
    g.current = {
      received: o,
      ts: t
    };
  }, [o, e]);
  let [_, v] = React.useState(!1),
    [y, b] = React.useState(!1),
    [, x] = React.useState(0);
  if (React.useEffect(() => {
    (e === `installing` || e === `applied` || e === `hidden`) && b(!1);
  }, [e]), React.useEffect(() => {
    a > 0 && b(!1);
  }, [a]), React.useEffect(() => {
    f === `connected` && b(!1);
  }, [f]), React.useEffect(() => {
    if (e !== `applied`) return;
    let t = setTimeout(() => c(), UpdateAppliedHideDelayMs_);
    return () => clearTimeout(t);
  }, [e, c]), React.useEffect(() => {
    if (e !== `available` && e !== `blocked_1h`) return;
    let t = setInterval(() => {
      l(), x(e => e + 1 & 255);
    }, UpdateBannerPollMs_);
    return () => clearInterval(t);
  }, [e, l]), React.useEffect(() => {
    e !== `blocked_1h` && _ && v(!1);
  }, [e, _]), r) return jsxRuntime.jsx(`div`, {
    style: {
      ...PrimaryRgb.banner,
      ...PrimaryRgb.installing
    },
    role: `alert`,
    "aria-live": `assertive`,
    children: jsxRuntime.jsx(`span`, {
      style: PrimaryRgb.label,
      children: `🔒 Subagent guard offline — auto-install paused (manual install still available)`
    })
  });
  if (e === `hidden` || !t) return null;
  function S() {
    y || (b(!0), d({
      type: `update-install-now`
    }));
  }
  let C,
    w = PrimaryRgb.available,
    T = null;
  switch (e) {
    case `downloading`:
      {
        w = PrimaryRgb.downloading;
        let e = ``;
        if (o > 0) {
          let t = s > 0 ? Math.floor(o * 100 / s) : null,
            n = (o / 1048576).toFixed(1),
            r = s > 0 ? `${n}/${(s / 1048576).toFixed(0)} MB` : `${n} MB`;
          e = `  ${t === null ? `` : `${t}%  `}${r}  ${m.toFixed(1)} MB/s`;
        }
        C = `v${t} 新版本下载中…${e}`;
        break;
      }
    case `available`:
      {
        w = PrimaryRgb.available;
        let e = n ? Math.max(0, Math.floor((Date.now() - n) / 6e4)) : null;
        C = e === null ? `Update available — installation paused while agents are active` : `Update available — installation paused while agents are active (waited ${e}m)`, T = jsxRuntime.jsxs(`button`, {
          style: PrimaryRgb.btn_primary,
          onClick: S,
          disabled: y,
          children: [`Install v`, t]
        });
        break;
      }
    case `countdown`:
      w = PrimaryRgb.available, C = `New version v${t} ready`, T = jsxRuntime.jsxs(`button`, {
        style: PrimaryRgb.btn_primary,
        onClick: S,
        disabled: y,
        children: [`Update to v`, t]
      });
      break;
    case `blocked_1h`:
      w = PrimaryRgb.installing, C = `Update blocked >1h by active agents`, T = jsxRuntime.jsxs(`button`, {
        style: PrimaryRgb.btn_danger,
        onClick: () => v(!0),
        disabled: y,
        children: [`Force Install v`, t]
      });
      break;
    case `installing`:
      w = PrimaryRgb.installing, C = `Updating to v${t}… (this terminal will reconnect)`;
      break;
    case `applied`:
      w = PrimaryRgb.applied, C = `Updated to v${t}`;
  }
  return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsxs(`div`, {
      style: {
        ...PrimaryRgb.banner,
        ...w
      },
      role: `status`,
      "aria-live": `polite`,
      children: [jsxRuntime.jsx(`span`, {
        style: PrimaryRgb.label,
        children: C
      }), i ? jsxRuntime.jsxs(`span`, {
        style: PrimaryRgb.reject_hint,
        children: [`(server rejected: `, i, `)`]
      }) : null, jsxRuntime.jsx(`span`, {
        style: PrimaryRgb.spacer
      }), T]
    }), _ ? jsxRuntime.jsx(`div`, {
      style: PrimaryRgb.modal_backdrop,
      role: `dialog`,
      "aria-modal": `true`,
      children: jsxRuntime.jsxs(`div`, {
        style: PrimaryRgb.modal_box,
        children: [jsxRuntime.jsxs(`div`, {
          style: PrimaryRgb.modal_title,
          children: [`Force install v`, t, `?`]
        }), jsxRuntime.jsx(`div`, {
          style: PrimaryRgb.modal_body,
          children: `This will kill all running agents. Continue?`
        }), jsxRuntime.jsxs(`div`, {
          style: PrimaryRgb.modal_actions,
          children: [jsxRuntime.jsx(`button`, {
            style: PrimaryRgb.btn_secondary,
            onClick: () => v(!1),
            children: `Cancel`
          }), jsxRuntime.jsx(`button`, {
            style: PrimaryRgb.btn_danger,
            onClick: function () {
              y || (b(!0), d({
                type: `update-install-now`,
                force: !0
              }), v(!1));
            },
            disabled: y,
            children: `Force Install`
          })]
        })]
      })
    }) : null]
  });
}

// ── FunctionDeclaration · WithSessionIdView
export function WithSessionIdView({
  sessionId: e,
  enabled: t,
  connected: n,
  localOpen: r,
  side: i = !1,
  items: a,
  cursor: o,
  children: s
}) {
  let c = React.useContext(Icons_739_Cw),
    l = React.useContext(FilePreview_yw),
    d = GetPathNodeId_() + `/` + e;
  React.useLayoutEffect(() => t ? l?.mount(d) : void 0, [l, t, d]);
  let [f, m] = React.useState(),
    [h, g] = React.useState(),
    [_, v] = React.useState(0),
    y = React.useRef(!1);
  React.useEffect(() => {
    n && !y.current && v(e => e + 1), y.current = n;
  }, [n]), React.useEffect(() => {
    if (!t) return;
    let e = () => {
      document.hidden || v(e => e + 1);
    };
    return window.addEventListener(`online`, e), document.addEventListener(`visibilitychange`, e), () => {
      window.removeEventListener(`online`, e), document.removeEventListener(`visibilitychange`, e);
    };
  }, [t]), React.useEffect(() => Helper_731_dw(e, t, n, (e, t) => {
    m(e), g(t);
  }), [t, n, e, o, _]);
  let b = function (e, t, n, r) {
      return !e || t === !1 || n === !1 ? !1 : t === !0 || n === !0 || r;
    }(Helper_80_cn(), r, f?.localOpen, !t || h instanceof WorkspaceFile_ow),
    x = React.useMemo(() => {
      let e = new Map(),
        n = new Map(),
        r = new Map(),
        o = Helper_736_gw(a, t ? f?.files ?? [] : []);
      for (let t = 0; t < a.length; t++) {
        let s = a[t];
        if (i && c && s.kind === `user` && s.inheritedFiles) {
          for (let r of s.inheritedFiles.values()) if (r) {
            let i = c.files.get(Icon_739Icon(r));
            i && !n.has(i.id) && (e.set(Icon_739Icon(r), i), n.set(i.id, t));
          }
        }
        if (s.kind === `assistant`) {
          r.set(s.key, t);
          for (let r of o.get(s.key) ?? []) e.set(Icon_739Icon(r.path), r), n.set(r.id, t);
        }
      }
      return {
        files: e,
        rows: o,
        local: b,
        problem: t && h ? {
          replyKey: Helper_725_nw(a),
          message: h.message,
          retry: () => v(e => e + 1)
        } : void 0,
        available: n,
        positions: r,
        open: e => l?.open({
          file: e,
          side: i,
          local: b,
          origin: d
        })
      };
    }, [t, f, h, a, c, i, b, l, d]);
  return jsxRuntime.jsx(Icons_739_Cw.Provider, {
    value: x,
    children: s
  });
}

// ── FunctionDeclaration · WithTeamIdView
export function WithTeamIdView({
  team_id: e,
  is_lead: t,
  on_close: n
}) {
  let r = Icon_532Icon(),
    i = useTeamsStore(t => t.teams.find(t => t.id === e)),
    a = useTeamsStore(t => t.tasks_by_team[e] || []),
    o = useTeamsStore(e => e.FetchTeamTasks),
    s = useTeamsStore(e => e.CreateTask),
    [c, l] = React.useState(new Set()),
    [d, f] = React.useState(!1),
    [m, h] = React.useState(null);
  return React.useEffect(() => {
    o(e).catch(e => h(e.message));
  }, [e]), jsxRuntime.jsx(`div`, {
    style: r ? OverlayRgb3.overlay_mobile : OverlayRgb3.overlay,
    onClick: n,
    children: jsxRuntime.jsxs(`div`, {
      style: r ? OverlayRgb3.panel_mobile : OverlayRgb3.panel,
      onClick: e => e.stopPropagation(),
      children: [jsxRuntime.jsxs(`div`, {
        style: OverlayRgb3.header,
        children: [jsxRuntime.jsxs(`div`, {
          style: OverlayRgb3.title_block,
          children: [jsxRuntime.jsx(`span`, {
            style: OverlayRgb3.title,
            children: `Tasks`
          }), i && jsxRuntime.jsx(`span`, {
            style: OverlayRgb3.team_name,
            children: i.name
          })]
        }), jsxRuntime.jsxs(`div`, {
          style: OverlayRgb3.header_actions,
          children: [t && jsxRuntime.jsx(`button`, {
            style: r ? OverlayRgb3.add_btn_mobile : OverlayRgb3.add_btn,
            className: `sessionDae-btn`,
            onClick: () => f(!0),
            children: `+ Add Task`
          }), jsxRuntime.jsx(`button`, {
            style: r ? OverlayRgb3.close_btn_mobile : OverlayRgb3.close_btn,
            onClick: n,
            children: `✕`
          })]
        })]
      }), m && jsxRuntime.jsxs(`div`, {
        style: OverlayRgb3.error,
        children: [`Failed to load tasks: `, m]
      }), jsxRuntime.jsx(`div`, {
        style: OverlayRgb3.list,
        children: a.length === 0 ? jsxRuntime.jsx(`div`, {
          style: OverlayRgb3.empty,
          children: `No tasks yet`
        }) : a.map(e => jsxRuntime.jsx(WithTaskView, {
          task: e,
          expanded: c.has(e.id),
          on_toggle: () => function (e) {
            l(t => {
              let n = new Set(t);
              return n.has(e) ? n.delete(e) : n.add(e), n;
            });
          }(e.id)
        }, e.id))
      }), d && jsxRuntime.jsx(Input4, {
        team_id: e,
        on_create: t => {
          s(e, t), f(!1);
        },
        on_cancel: () => f(!1)
      })]
    })
  });
}

// ── FunctionDeclaration · Input4
function Input4({
  team_id: e,
  on_create: t,
  on_cancel: n
}) {
  let [r, i] = React.useState(``),
    [a, o] = React.useState(``);
  return jsxRuntime.jsx(`div`, {
    style: OverlayRgb3.add_form_wrap,
    children: jsxRuntime.jsxs(`div`, {
      style: OverlayRgb3.add_form,
      children: [jsxRuntime.jsx(`div`, {
        style: OverlayRgb3.section_label,
        children: `New Task`
      }), jsxRuntime.jsx(`input`, {
        style: OverlayRgb3.input,
        placeholder: `Title`,
        autoFocus: !0,
        value: r,
        onChange: e => i(e.target.value)
      }), jsxRuntime.jsx(`textarea`, {
        style: {
          ...OverlayRgb3.input,
          minHeight: 60,
          fontFamily: `inherit`
        },
        placeholder: `Description (optional)`,
        value: a,
        onChange: e => o(e.target.value)
      }), jsxRuntime.jsxs(`div`, {
        style: {
          display: `flex`,
          gap: 8,
          justifyContent: `flex-end`
        },
        children: [jsxRuntime.jsx(`button`, {
          style: OverlayRgb3.cancel_btn,
          className: `sessionDae-btn`,
          onClick: n,
          children: `Cancel`
        }), jsxRuntime.jsx(`button`, {
          style: OverlayRgb3.submit_btn,
          className: `sessionDae-btn`,
          disabled: !r.trim(),
          onClick: () => t({
            title: r.trim(),
            description: a
          }),
          children: `Create`
        })]
      })]
    })
  });
}

// ── VariableDeclaration · OverlayRgb3
export var OverlayRgb3 = {
  overlay: {
    position: `fixed`,
    inset: 0,
    background: `rgba(var(--sessionDae-overlay-rgb), 0.4)`,
    display: `flex`,
    alignItems: `center`,
    justifyContent: `center`,
    zIndex: 100
  },
  panel: {
    background: DESIGN_TOKENS.surface_pearl,
    borderRadius: 14,
    width: 640,
    maxWidth: `92vw`,
    maxHeight: `85vh`,
    overflow: `hidden`,
    display: `flex`,
    flexDirection: `column`,
    boxShadow: `0 4px 24px rgba(var(--sessionDae-overlay-rgb), 0.12)`
  },
  overlay_mobile: {
    position: `fixed`,
    inset: 0,
    background: `rgba(var(--sessionDae-overlay-rgb), 0.4)`,
    display: `flex`,
    flexDirection: `column`,
    zIndex: 100
  },
  panel_mobile: {
    background: DESIGN_TOKENS.surface_pearl,
    borderRadius: 0,
    width: `100%`,
    maxWidth: `100%`,
    height: `100%`,
    maxHeight: `100%`,
    overflow: `hidden`,
    display: `flex`,
    flexDirection: `column`
  },
  header: {
    padding: `14px 18px`,
    display: `flex`,
    justifyContent: `space-between`,
    alignItems: `center`,
    borderBottom: `1px solid ${DESIGN_TOKENS.hairline}`
  },
  title_block: {
    display: `flex`,
    alignItems: `baseline`,
    gap: 8
  },
  title: {
    fontSize: 16,
    fontWeight: 600,
    color: DESIGN_TOKENS.ink
  },
  team_name: {
    fontSize: 12,
    color: DESIGN_TOKENS.ink_muted_48
  },
  header_actions: {
    display: `flex`,
    gap: 8,
    alignItems: `center`
  },
  add_btn: {
    padding: `5px 12px`,
    background: DESIGN_TOKENS.primary,
    border: `none`,
    borderRadius: 9999,
    color: DESIGN_TOKENS.on_primary,
    fontSize: 13,
    cursor: `pointer`
  },
  add_btn_mobile: {
    padding: `5px 12px`,
    background: DESIGN_TOKENS.primary,
    border: `none`,
    borderRadius: 9999,
    color: DESIGN_TOKENS.on_primary,
    fontSize: 13,
    cursor: `pointer`,
    minHeight: 44
  },
  close_btn: {
    background: `none`,
    border: `none`,
    color: DESIGN_TOKENS.ink_muted_48,
    cursor: `pointer`,
    fontSize: 18
  },
  close_btn_mobile: {
    background: `none`,
    border: `none`,
    color: DESIGN_TOKENS.ink_muted_48,
    cursor: `pointer`,
    fontSize: 18,
    minHeight: 44,
    minWidth: 44
  },
  list: {
    flex: 1,
    overflowY: `auto`,
    padding: 12,
    display: `flex`,
    flexDirection: `column`,
    gap: 6
  },
  empty: {
    color: DESIGN_TOKENS.ink_muted_48,
    textAlign: `center`,
    padding: 24,
    fontSize: 13
  },
  error: {
    margin: 12,
    padding: `8px 12px`,
    background: `rgba(var(--sessionDae-error-rgb), 0.06)`,
    color: DESIGN_TOKENS.error,
    borderRadius: 8,
    fontSize: 13
  },
  task: {
    padding: `8px 12px`,
    background: DESIGN_TOKENS.surface_pearl,
    border: `1px solid ${DESIGN_TOKENS.hairline}`,
    borderRadius: 10,
    cursor: `pointer`
  },
  task_header: {
    display: `flex`,
    alignItems: `center`,
    gap: 8
  },
  status_dot: {
    width: 8,
    height: 8,
    borderRadius: `50%`,
    flexShrink: 0
  },
  task_title: {
    fontSize: 13,
    color: DESIGN_TOKENS.ink,
    flex: 1,
    whiteSpace: `nowrap`,
    overflow: `hidden`,
    textOverflow: `ellipsis`
  },
  status_pill: {
    fontSize: 10,
    fontWeight: 700,
    padding: `1px 6px`,
    borderRadius: 10,
    border: `1px solid`,
    textTransform: `uppercase`
  },
  assignee: {
    fontSize: 11,
    color: DESIGN_TOKENS.primary,
    fontFamily: `'SF Mono', ui-monospace, monospace`
  },
  dep_badge: {
    fontSize: 10,
    color: DESIGN_TOKENS.ink_muted_48,
    background: DESIGN_TOKENS.canvas_parchment,
    padding: `1px 5px`,
    borderRadius: 6
  },
  task_body: {
    marginTop: 8,
    paddingTop: 8,
    borderTop: `1px solid ${DESIGN_TOKENS.hairline}`,
    display: `flex`,
    flexDirection: `column`,
    gap: 6
  },
  task_desc: {
    fontSize: 12,
    color: DESIGN_TOKENS.ink,
    whiteSpace: `pre-wrap`
  },
  summary: {
    fontSize: 12,
    color: DESIGN_TOKENS.ink
  },
  artifacts: {
    fontSize: 11
  },
  artifact_row: {
    fontFamily: `'SF Mono', ui-monospace, monospace`,
    color: DESIGN_TOKENS.primary,
    padding: `1px 0`
  },
  section_label: {
    fontSize: 11,
    color: DESIGN_TOKENS.ink_muted_48,
    fontWeight: 600,
    textTransform: `uppercase`,
    letterSpacing: `0.4px`
  },
  meta: {
    display: `flex`,
    gap: 12,
    fontSize: 10,
    color: DESIGN_TOKENS.ink_muted_48
  },
  add_form_wrap: {
    borderTop: `1px solid ${DESIGN_TOKENS.hairline}`,
    padding: 12,
    background: DESIGN_TOKENS.surface_tile
  },
  add_form: {
    display: `flex`,
    flexDirection: `column`,
    gap: 8
  },
  input: {
    padding: `8px 10px`,
    background: DESIGN_TOKENS.surface_pearl,
    border: `1px solid ${DESIGN_TOKENS.hairline}`,
    borderRadius: 8,
    fontSize: 13,
    outline: `none`
  },
  cancel_btn: {
    padding: `6px 14px`,
    background: `transparent`,
    border: `1px solid ${DESIGN_TOKENS.hairline}`,
    borderRadius: 9999,
    color: DESIGN_TOKENS.ink,
    fontSize: 13,
    cursor: `pointer`
  },
  submit_btn: {
    padding: `6px 16px`,
    background: DESIGN_TOKENS.primary,
    border: `none`,
    borderRadius: 9999,
    color: DESIGN_TOKENS.on_primary,
    fontSize: 13,
    cursor: `pointer`
  }
};

// ── VariableDeclaration · useModalRequestStore
export var useModalRequestStore = CreateStore_((e, t) => ({
  handler: null,
  SetHandler(t) {
    e({
      handler: t
    });
  },
  Request(e) {
    try {
      t().handler?.(e);
    } catch {}
  }
}));

// ── FunctionDeclaration · ShellOutputRequest_
export function ShellOutputRequest_(e, t, n) {
  let r = Nodes_214_B(t => t.shells_.get(e)),
    i = useConnectionStore(e => e.status),
    [a, o] = React.useState(!1),
    [s, c] = React.useState(!1),
    [l, d] = React.useReducer(Helper_1050_yz, SessionStop_z),
    [f, p] = React.useState(() => Date.now()),
    m = React.useRef(l);
  m.current = l;
  let h = r?.shells ?? [],
    g = function (e, t) {
      if (e != null && e.shells.length !== 0) return {
        running: t || e.stale ? 0 : e.shells.filter(e => e.status === `running`).length,
        has_any: !0
      };
    }(r, t),
    _ = Helper_1041_lz(h, l.task_id, s),
    v = h.find(e => e.task_id === _),
    y = v != null && Helper_1040_cz(v, r?.stale === !0, t) === `running`;
  React.useEffect(() => {
    _ !== l.task_id && d({
      type: `select`,
      task_id: _
    });
  }, [_, l.task_id]), React.useEffect(() => {
    a && i === `connected` || d({
      type: `reset`
    });
  }, [a, i]), React.useEffect(() => {
    let t = function (e) {
        return Util_459_iy.add(e), () => {
          Util_459_iy.delete(e);
        };
      }(t => {
        t.session_id === e && d(t.error == null ? {
          type: `output`,
          task_id: t.task_id,
          req_seq: t.req_seq,
          offset: t.offset,
          data: t.data,
          next_offset: t.next_offset,
          head_truncated: t.head_truncated
        } : {
          type: `output`,
          task_id: t.task_id,
          req_seq: t.req_seq,
          error: t.error
        });
      }),
      n = function (e) {
        return Util_459_ay.add(e), () => {
          Util_459_ay.delete(e);
        };
      }(t => {
        t.session_id === e && d({
          type: `kill_ack`,
          intent_id: t.intent_id,
          result: t.result
        });
      });
    return () => {
      t(), n();
    };
  }, [e]);
  let b = React.useRef(0);
  React.useEffect(() => {
    if (!a || i !== `connected`) return;
    let t = () => {
      let t = m.current;
      (function (e, t) {
        return e.task_id != null && e.inflight_seq === void 0 && e.error === void 0;
      })(t, !0) && t.task_id != null && (d({
        type: `request`
      }), useConnectionStore.getState().Send({
        type: `shell-output-request`,
        session_id: e,
        task_id: t.task_id,
        offset: t.next_offset,
        req_seq: t.seq + 1
      }));
    };
    if (l.inflight_seq === void 0 && l.error === void 0 && l.task_id != null) {
      let e = l.next_offset < 0;
      if (function (e, t) {
        return e.next_offset < 0 || t || !e.eof;
      }(l, y)) {
        let n = e ? 0 : Math.max(0, Util_1039_sz - (Date.now() - b.current)),
          r = setTimeout(() => {
            b.current = Date.now(), t();
          }, n);
        return () => clearTimeout(r);
      }
    }
  }, [a, i, e, l, y]), React.useEffect(() => {
    if (l.kill.phase !== `hint`) return;
    let e = setTimeout(() => d({
      type: `hint_clear`
    }), Util_1051_bz);
    return () => clearTimeout(e);
  }, [l.kill]), React.useEffect(() => {
    if (!a) return;
    let e = setInterval(() => p(Date.now()), 1e3);
    return () => clearInterval(e);
  }, [a]);
  let x = React.useCallback(e => {
      c(!0), d({
        type: `select`,
        task_id: e
      });
    }, []),
    S = React.useCallback(() => {
      let t = m.current;
      if (t.task_id == null) return;
      let n = crypto.randomUUID();
      d({
        type: `kill_confirm`,
        intent_id: n
      }), useConnectionStore.getState().Send({
        type: `shell-kill`,
        session_id: e,
        task_id: t.task_id,
        intent_id: n
      });
    }, [e]),
    C = r?.stale === !0;
  return {
    badge: g,
    open: a,
    SetOpen: o,
    overlay_props: {
      rows: React.useMemo(() => h.map(e => {
        let r = Helper_1040_cz(e, C, t);
        return {
          task_id: e.task_id,
          title: Helper_1048_gz(e),
          subtitle: Helper_1047_hz(e, r, f, e.agent_id == null ? void 0 : n(e.agent_id) ?? e.agent_id),
          display: r
        };
      }), [h, C, t, f, n]),
      running_count: g?.running ?? 0,
      selected_task_id: _,
      selected_title: v == null ? void 0 : Helper_1048_gz(v),
      output: {
        text: l.buf,
        head_truncated: l.head_truncated,
        error: l.error
      },
      kill: l.kill,
      can_kill: function (e, t, n) {
        return e == null || t == null ? !1 : e.status === `running` && t.shell_control && !t.stale && !n;
      }(v, r, t),
      on_select: x,
      on_kill_request: () => d({
        type: `kill_request`
      }),
      on_kill_confirm: S,
      on_kill_cancel: () => d({
        type: `kill_cancel`
      })
    }
  };
}

// ── FunctionDeclaration · Input5
function Input5({
  commands: e,
  input_el_ref: t,
  on_close: n
}) {
  let [r, i] = React.useState(``),
    a = useUiPrefsStore(e => e.prefs.skill_bar?.order ?? []),
    o = React.useRef(null);
  function s() {
    n(), t?.current?.focus();
  }
  function c(e, t) {
    let n = Helper_372_mg(e);
    return (t ?? []).find(e => Helper_372_mg(e.name) === n);
  }
  React.useEffect(() => {
    function e(e) {
      e.target instanceof Node && o.current?.contains(e.target) || s();
    }
    return document.addEventListener(`mousedown`, e), () => document.removeEventListener(`mousedown`, e);
  }, [n, t]);
  let l = Helper_375_g(e ?? [], `/` + Helper_372_mg(r)),
    d = r.trim().length > 0,
    f = c(r, e);
  return jsxRuntime.jsxs(`div`, {
    ref: o,
    style: Composer_1095_CV.panel,
    children: [jsxRuntime.jsx(`input`, {
      style: Composer_1095_CV.search,
      autoFocus: !0,
      value: r,
      placeholder: `搜索命令,或输入自定义文本…`,
      onChange: e => i(e.target.value),
      onKeyDown: t => {
        t.key === `Enter` && (c(r, e) === void 0 ? useUiPrefsStore.getState().PinText(r) : useUiPrefsStore.getState().PinCommand(r), s()), t.key === `Escape` && s();
      }
    }), d && jsxRuntime.jsxs(`button`, {
      type: `button`,
      style: {
        ...Composer_1095_CV.free_text,
        ...(f ? Composer_1095_CV.free_text_dim : null)
      },
      onMouseDown: e => {
        e.preventDefault(), useUiPrefsStore.getState().PinText(r), s();
      },
      children: [jsxRuntime.jsxs(`span`, {
        children: [`❝ 钉住自定义文本 “`, r.trim(), `”`]
      }), !f && jsxRuntime.jsx(`span`, {
        style: Composer_1095_CV.kbd,
        children: `↵`
      })]
    }), jsxRuntime.jsx(`div`, {
      style: Composer_1095_CV.section_label,
      children: `命令 / SKILLS`
    }), l.length === 0 && jsxRuntime.jsx(`div`, {
      style: Composer_1095_CV.empty_hint,
      children: r.trim().length === 0 ? `无可用命令(会话 caps 未到),可直接输入文字钉文本` : `无匹配命令`
    }), l.map(e => {
      let t = Helper_372_mg(e.name),
        n = a.includes(t);
      return jsxRuntime.jsxs(`button`, {
        type: `button`,
        style: {
          ...Composer_1095_CV.row,
          ...(n ? Composer_1095_CV.row_pinned : null)
        },
        onMouseDown: e => {
          e.preventDefault(), n ? useUiPrefsStore.getState().UnpinCommand(t) : useUiPrefsStore.getState().PinCommand(t);
        },
        children: [jsxRuntime.jsx(`span`, {
          style: Composer_1095_CV.toggle,
          children: n ? `−` : `+`
        }), jsxRuntime.jsx(`span`, {
          style: Composer_1095_CV.name,
          children: e.name
        }), e.description !== `` && jsxRuntime.jsx(`span`, {
          style: Composer_1095_CV.desc,
          children: e.description
        })]
      }, e.name);
    })]
  });
}

// ── FunctionDeclaration · Input6
export function Input6({
  commands: e,
  inject_ref: t,
  input_el_ref: n,
  input_focused: r,
  prompt_hovered: i,
  mobile: a,
  reject_hint: o
}) {
  let s = useUiPrefsStore(e => e.prefs.skill_bar?.order ?? []),
    c = useUiPrefsStore(e => e.prefs.skill_bar?.texts ?? []),
    l = useUiPrefsStore(e => e.prefs.skill_bar?.auto_hide ?? !1),
    [d, f] = React.useState(null),
    [m, h] = React.useState(!1),
    [g, _] = React.useState(!1),
    [v, y] = React.useState(!1),
    [b, x] = React.useState(!1),
    S = React.useRef(null),
    C = React.useRef(null),
    w = Helper_1093_xV(s, c, e),
    T = l === !0 && (i || b || r || m),
    E = l === !1 ? `in-flow` : v ? `floating` : `hidden`;
  React.useEffect(() => {
    T ? (C.current &&= (clearTimeout(C.current), null), y(!0)) : C.current ||= setTimeout(() => {
      C.current = null, y(!1);
    }, 300);
  }, [T]), React.useEffect(() => {
    l || (C.current &&= (clearTimeout(C.current), null), y(!1));
  }, [l]), React.useEffect(() => () => {
    C.current && clearTimeout(C.current);
  }, []);
  function D() {
    let e = S.current;
    e != null && _(e.scrollWidth > e.clientWidth);
  }
  React.useEffect(() => {
    D();
  }, [w.length]), React.useEffect(() => {
    D();
  }, [E]);
  let O = jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`span`, {
      style: Composer_1097_TV.quick_label,
      children: `快捷`
    }), w.length === 0 ? jsxRuntime.jsx(`button`, {
      type: `button`,
      "aria-label": `pin command or text`,
      style: Composer_1097_TV.ghost_chip,
      onMouseDown: e => e.stopPropagation(),
      onClick: () => h(!m),
      children: jsxRuntime.jsxs(`span`, {
        style: {
          display: `inline-flex`,
          alignItems: `center`,
          gap: 4
        },
        children: [jsxRuntime.jsx(Icon, {
          name: `plus`,
          size: 12
        }), `常用命令`]
      })
    }) : jsxRuntime.jsx(`div`, {
      ref: S,
      style: {
        ...Composer_1097_TV.chips_scroll,
        ...(g ? Composer_1097_TV.chips_overflow_mask : null)
      },
      onScroll: e => _(e.currentTarget.scrollWidth > e.currentTarget.clientWidth),
      children: w.map(e => {
        let n = `${e.kind}:${e.name}`,
          r = e.kind === `cmd` ? `/` + e.name + ` ` : e.name + ` `;
        return jsxRuntime.jsxs(`div`, {
          style: {
            ...Composer_1097_TV.chip,
            ...(d === n ? Composer_1097_TV.chip_hover : null),
            ...(a ? Composer_1097_TV.chip_mobile : null)
          },
          title: e.kind === `cmd` ? e.description : void 0,
          onMouseEnter: () => f(n),
          onMouseLeave: () => f(null),
          onClick: e => {
            e.target === e.currentTarget && t?.current?.(r);
          },
          children: [jsxRuntime.jsx(Icon, {
            name: `pin`,
            size: 11,
            style: {
              color: BUBBLE_COLOR_TOKENS.userAccent,
              flexShrink: 0
            }
          }), jsxRuntime.jsx(`button`, {
            type: `button`,
            style: Composer_1097_TV.chip_text,
            onClick: e => {
              e.stopPropagation(), t?.current?.(r);
            },
            children: e.kind === `cmd` ? `/` + e.name : e.name
          }), jsxRuntime.jsx(`button`, {
            type: `button`,
            "aria-label": `unpin`,
            style: {
              ...Composer_1097_TV.chip_close,
              opacity: d === n ? `1` : `0`,
              ...(a ? Composer_1097_TV.chip_close_mobile : null)
            },
            onClick: t => {
              t.stopPropagation(), e.kind === `cmd` ? useUiPrefsStore.getState().UnpinCommand(e.name) : useUiPrefsStore.getState().UnpinText(e.name);
            },
            children: jsxRuntime.jsx(Icon, {
              name: `close`,
              size: 10
            })
          })]
        }, n);
      })
    }), w.length > 0 && jsxRuntime.jsx(`div`, {
      style: Composer_1097_TV.plus_wrap,
      children: jsxRuntime.jsxs(`button`, {
        type: `button`,
        "aria-label": `pin command or text`,
        style: {
          ...Composer_1097_TV.plus,
          ...(a ? Composer_1097_TV.plus_mobile : null)
        },
        onMouseDown: e => e.stopPropagation(),
        onClick: () => h(!m),
        children: [jsxRuntime.jsx(Icon, {
          name: `plus`,
          size: 13
        }), o && jsxRuntime.jsx(`span`, {
          "aria-hidden": `true`,
          style: Composer_1097_TV.plus_dot
        })]
      })
    }), jsxRuntime.jsxs(`label`, {
      style: Composer_1097_TV.auto_hide_wrap,
      title: `勾选后隐藏 skillbar,悬停 ❯ 显示`,
      children: [jsxRuntime.jsxs(`span`, {
        style: Composer_1097_TV.auto_hide_checkbox_container,
        children: [jsxRuntime.jsx(`input`, {
          type: `checkbox`,
          checked: l,
          onChange: e => useUiPrefsStore.getState().SetSkillBarAutoHide(e.target.checked),
          style: {
            ...Composer_1097_TV.auto_hide_checkbox,
            ...(l ? Composer_1097_TV.auto_hide_checkbox_checked : null)
          }
        }), l && jsxRuntime.jsx(`span`, {
          style: Composer_1097_TV.auto_hide_check_mark,
          children: jsxRuntime.jsx(Icon, {
            name: `check`,
            size: 9
          })
        })]
      }), jsxRuntime.jsx(`span`, {
        style: Composer_1097_TV.auto_hide_label,
        children: `自动隐藏`
      })]
    }), m && jsxRuntime.jsx(Input5, {
      commands: e,
      input_el_ref: n,
      on_close: () => h(!1)
    })]
  });
  return E === `hidden` ? null : E === `floating` ? jsxRuntime.jsx(`div`, {
    style: {
      ...Composer_1097_TV.floating_strip,
      ...(a ? Composer_1097_TV.strip_mobile : {})
    },
    onMouseEnter: () => x(!0),
    onMouseLeave: () => x(!1),
    children: O
  }) : jsxRuntime.jsx(`div`, {
    style: {
      ...Composer_1097_TV.strip,
      ...(a ? Composer_1097_TV.strip_mobile : {})
    },
    onMouseEnter: () => x(!0),
    onMouseLeave: () => x(!1),
    children: O
  });
}

// ── FunctionDeclaration · WithInjectRefsView
export function WithInjectRefsView({
  inject_refs: e
}) {
  let t = React.useContext(Icons_500_o4),
    n = usePaneLayoutStore(e => e.root),
    r = Icon_532Icon(),
    i = Resize_(),
    a = useUiPrefsStore(e => e.prefs.sidebar.width),
    o = React.useSyncExternalStore(WorkspaceNav_2, WorkspaceNav_, () => void 0);
  if (!n) return null;
  if (r) return jsxRuntime.jsx(WithRoot2, {
    root: n,
    inject_refs: e
  });
  let s = Helper_1180_bG(n);
  return jsxRuntime.jsx(`div`, {
    style: {
      flex: 1,
      display: `flex`,
      overflow: `hidden`
    },
    children: jsxRuntime.jsx(WithNodeView, {
      node: n,
      inject_refs: e,
      pane_count: s,
      viewport_width: i,
      sidebar_width: t || i <= 950 ? 0 : o ?? Helper_22_A(i, a)
    })
  });
}

// ── FunctionDeclaration · FileRetryView
export function FileRetryView() {
  let e = useOpenPreviewStore(e => e.preview_name),
    t = useOpenPreviewStore(e => e.raw_content),
    n = useOpenPreviewStore(e => e.source_path),
    r = useOpenPreviewStore(e => e.loading),
    i = useOpenPreviewStore(e => e.error),
    a = useOpenPreviewStore(e => e.ClosePreview),
    o = useOpenPreviewStore(e => e.OpenPreview),
    s = n ? n.split(`/`).pop() ?? `${e ?? `agent`}.md` : `${e ?? `agent`}.md`;
  return jsxRuntime.jsxs(`div`, {
    style: RetryCancel_eK.shell,
    children: [jsxRuntime.jsxs(`div`, {
      style: RetryCancel_eK.header,
      children: [jsxRuntime.jsxs(`button`, {
        style: RetryCancel_eK.back_btn,
        className: `sessionDae-btn`,
        onClick: a,
        title: `返回终端`,
        "aria-label": `back to terminal`,
        children: [`←`, ` 返回终端`]
      }), jsxRuntime.jsx(`span`, {
        style: RetryCancel_eK.file_name,
        title: n ?? void 0,
        children: s
      }), jsxRuntime.jsx(`span`, {
        style: RetryCancel_eK.scope_hint,
        children: `read-only preview`
      })]
    }), jsxRuntime.jsx(`div`, {
      style: RetryCancel_eK.body,
      children: r ? jsxRuntime.jsx(`div`, {
        style: RetryCancel_eK.message,
        children: `加载中…`
      }) : i ? jsxRuntime.jsxs(`div`, {
        style: RetryCancel_eK.error_box,
        children: [jsxRuntime.jsxs(`div`, {
          style: RetryCancel_eK.error_text,
          children: [`无法读取 agent 文件: `, i]
        }), e && jsxRuntime.jsx(`button`, {
          style: RetryCancel_eK.retry_btn,
          className: `sessionDae-btn`,
          onClick: () => o(e),
          children: `重试`
        })]
      }) : t == null ? jsxRuntime.jsx(`div`, {
        style: RetryCancel_eK.message,
        children: `未选择 agent`
      }) : jsxRuntime.jsx(`pre`, {
        style: RetryCancel_eK.pre,
        children: t
      })
    })]
  });
}

// ── VariableDeclaration · Connection_1231_cJ
export var Connection_1231_cJ = {
  needs_you: DESIGN_TOKENS.warning,
  failed: DESIGN_TOKENS.error,
  review: DESIGN_TOKENS.info,
  working: DESIGN_TOKENS.primary,
  idle: DESIGN_TOKENS.ink_muted_48,
  offline: DESIGN_TOKENS.ink_muted_48
};

// ── FunctionDeclaration · Helper_1301_cZ
export function Helper_1301_cZ(e) {
  return e != null && Helper_146_ia(e) === `offline`;
}

// ── VariableDeclaration · PrimaryRgb4
export var PrimaryRgb4 = {
  segment: {
    display: `inline-flex`,
    alignItems: `center`,
    gap: 6,
    marginLeft: 2,
    paddingLeft: 10,
    borderLeft: `1px solid ${DESIGN_TOKENS.hairline}`,
    minWidth: 0
  },
  prefix: {
    color: DESIGN_TOKENS.ink_muted_48,
    fontSize: 12,
    flexShrink: 0
  },
  offline_prefix: {
    color: DESIGN_TOKENS.error,
    fontWeight: 600,
    fontSize: 12,
    flexShrink: 0
  },
  name: {
    color: DESIGN_TOKENS.ink,
    fontWeight: 600,
    fontSize: 12,
    maxWidth: 180,
    overflow: `hidden`,
    textOverflow: `ellipsis`,
    whiteSpace: `nowrap`
  },
  return_btn: {
    padding: `1px 8px`,
    background: `transparent`,
    border: `1px solid rgba(var(--sessionDae-primary-rgb), 0.4)`,
    borderRadius: 9999,
    color: DESIGN_TOKENS.primary,
    fontSize: 11,
    lineHeight: `16px`,
    cursor: `pointer`,
    flexShrink: 0
  },
  return_btn_offline: {
    border: `1px solid ${DESIGN_TOKENS.error}`,
    color: DESIGN_TOKENS.error
  }
};

// ── FunctionDeclaration · Helper_1321_aQ
export function Helper_1321_aQ() {
  let e = navigator,
    t = window.screen,
    n = useSessionStore.getState().sessions.length;
  return {
    user_agent: e.userAgent,
    platform: e.platform,
    resolution: `${t.width}x${t.height}`,
    session_count: String(n),
    viewport: `${window.innerWidth}x${window.innerHeight}`,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || `unknown`
  };
}

// ── VariableDeclaration · ErrorRgb2
export var ErrorRgb2 = {
  root: {
    display: `flex`,
    flexDirection: `row`,
    alignItems: `center`,
    gap: 8,
    height: 48,
    padding: `0 12px`,
    background: DESIGN_TOKENS.surface_pearl,
    borderBottom: `1px solid ${DESIGN_TOKENS.hairline}`,
    flexShrink: 0
  },
  menu_button: {
    minWidth: 44,
    height: 44,
    display: `flex`,
    alignItems: `center`,
    justifyContent: `center`,
    background: `none`,
    border: `none`,
    color: DESIGN_TOKENS.ink,
    cursor: `pointer`,
    flexShrink: 0
  },
  session_name: {
    flex: 1,
    minWidth: 0,
    overflow: `hidden`,
    textOverflow: `ellipsis`,
    whiteSpace: `nowrap`,
    fontSize: 15,
    fontWeight: 600
  },
  info_badge: {
    display: `flex`,
    alignItems: `center`,
    gap: 4,
    minHeight: 44,
    padding: `0 8px`,
    background: `none`,
    border: `none`,
    cursor: `pointer`,
    flexShrink: 0
  },
  info_dot: {
    width: 8,
    height: 8,
    borderRadius: `50%`,
    background: DESIGN_TOKENS.error,
    flexShrink: 0
  },
  info_count: {
    fontSize: 13,
    fontWeight: 600,
    color: DESIGN_TOKENS.error
  },
  node_chip: {
    display: `flex`,
    alignItems: `center`,
    alignSelf: `center`,
    height: 26,
    padding: `0 9px`,
    borderRadius: 9999,
    border: `1px solid ${DESIGN_TOKENS.hairline}`,
    background: DESIGN_TOKENS.surface_tile,
    color: DESIGN_TOKENS.ink,
    fontSize: 12,
    fontFamily: `'IBM Plex Mono', ui-monospace, monospace`,
    fontWeight: 600,
    letterSpacing: .2,
    maxWidth: 96,
    overflow: `hidden`,
    textOverflow: `ellipsis`,
    whiteSpace: `nowrap`,
    cursor: `pointer`,
    flexShrink: 0
  },
  node_chip_offline: {
    border: `1px solid ${DESIGN_TOKENS.error}`,
    background: `rgba(var(--sessionDae-error-rgb), 0.10)`,
    color: DESIGN_TOKENS.error
  },
  features_button: {
    minWidth: 44,
    height: 44,
    display: `flex`,
    alignItems: `center`,
    justifyContent: `center`,
    background: `none`,
    border: `none`,
    color: DESIGN_TOKENS.ink,
    cursor: `pointer`,
    flexShrink: 0
  }
};

// ── VariableDeclaration · PrimaryRgb_s, PrimaryRgb_c, PrimaryRgb_l
export var PrimaryRgb_s = {
    root: {
      display: `flex`,
      height: `100vh`,
      background: DESIGN_TOKENS.canvas
    },
    main: {
      flex: 1,
      display: `flex`,
      flexDirection: `column`,
      overflow: `hidden`
    },
    status_bar: {
      display: `flex`,
      alignItems: `center`,
      justifyContent: `space-between`,
      height: 40,
      padding: `0 16px`,
      background: DESIGN_TOKENS.canvas,
      borderBottom: `1px solid ${DESIGN_TOKENS.hairline}`,
      flexShrink: 0
    },
    brand_row: {
      display: `inline-flex`,
      alignItems: `center`,
      gap: 8
    },
    brand: {
      fontSize: 13,
      fontWeight: 650,
      letterSpacing: `-0.01em`,
      color: DESIGN_TOKENS.ink
    },
    version_pill: {
      fontSize: 10.5,
      fontWeight: 650,
      color: DESIGN_TOKENS.ink_muted_48,
      background: `rgba(var(--sessionDae-scrim-rgb), 0.06)`,
      borderRadius: 9999,
      padding: `2px 8px`,
      fontVariantNumeric: `tabular-nums`
    },
    status: {
      display: `flex`,
      alignItems: `center`,
      gap: 6
    },
    status_text: {
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 12
    },
    dot: {
      width: 7,
      height: 7,
      borderRadius: `50%`
    },
    terminal_area: {
      flex: 1,
      display: `flex`,
      overflow: `hidden`,
      padding: 0
    },
    empty: {
      flex: 1,
      display: `flex`,
      flexDirection: `column`,
      alignItems: `center`,
      justifyContent: `center`,
      color: DESIGN_TOKENS.ink_muted_48,
      padding: 24
    },
    empty_icon: {
      display: `grid`,
      placeItems: `center`,
      width: 44,
      height: 44,
      borderRadius: 12,
      background: DESIGN_TOKENS.tint,
      border: `1px solid ${DESIGN_TOKENS.tint_border}`,
      color: DESIGN_TOKENS.primary,
      marginBottom: 16
    },
    empty_title: {
      fontSize: 20,
      fontWeight: 650,
      letterSpacing: `-0.01em`,
      color: DESIGN_TOKENS.ink,
      marginBottom: 6
    },
    empty_desc: {
      fontSize: 13,
      color: DESIGN_TOKENS.ink_muted_48,
      marginBottom: 18,
      textAlign: `center`,
      maxWidth: 380,
      lineHeight: 1.5
    },
    empty_actions: {
      display: `flex`,
      alignItems: `center`,
      gap: 8
    },
    empty_btn: {
      height: 34,
      padding: `0 14px`,
      borderRadius: 7,
      fontSize: 13,
      fontWeight: 600,
      gap: 6,
      display: `inline-flex`,
      alignItems: `center`,
      justifyContent: `center`,
      cursor: `pointer`
    },
    empty_secondary: {
      height: 34,
      padding: `0 12px`,
      borderRadius: 7,
      fontSize: 13,
      fontWeight: 550,
      gap: 6,
      display: `inline-flex`,
      alignItems: `center`,
      justifyContent: `center`,
      cursor: `pointer`
    },
    import_cards: {
      display: `flex`,
      gap: 10,
      marginTop: 18,
      width: `100%`,
      maxWidth: 460
    },
    import_card: {
      flex: 1,
      minWidth: 0,
      display: `flex`,
      alignItems: `center`,
      gap: 10,
      padding: `12px 14px`,
      textAlign: `left`,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 10,
      background: DESIGN_TOKENS.surface_pearl,
      color: DESIGN_TOKENS.ink,
      cursor: `pointer`
    },
    import_tile: {
      flex: `none`,
      width: 28,
      height: 24,
      display: `grid`,
      placeItems: `center`,
      borderRadius: 6,
      background: DESIGN_TOKENS.surface_chip,
      color: DESIGN_TOKENS.ink_muted_48,
      fontFamily: `'SF Mono', ui-monospace, monospace`,
      fontSize: 11,
      fontWeight: 650
    },
    import_card_text: {
      flex: 1,
      minWidth: 0,
      display: `flex`,
      flexDirection: `column`,
      gap: 2
    },
    import_card_title: {
      fontSize: 13,
      fontWeight: 650,
      color: DESIGN_TOKENS.ink
    },
    import_card_sub: {
      fontSize: 11.5,
      color: DESIGN_TOKENS.ink_muted_48
    },
    import_card_go: {
      flex: `none`,
      fontSize: 11.5,
      fontWeight: 600,
      color: DESIGN_TOKENS.primary
    },
    empty_hint: {
      marginTop: 16,
      fontSize: 12,
      color: DESIGN_TOKENS.faint,
      textAlign: `center`
    },
    empty_link: {
      background: `none`,
      border: `none`,
      padding: 0,
      color: DESIGN_TOKENS.primary,
      fontSize: 12,
      fontFamily: `inherit`,
      cursor: `pointer`,
      textDecoration: `underline`
    },
    reconnect_banner: {
      display: `flex`,
      alignItems: `center`,
      justifyContent: `center`,
      gap: 12,
      padding: `8px 16px`,
      background: `rgba(var(--sessionDae-error-rgb), 0.08)`,
      borderBottom: `1px solid rgba(var(--sessionDae-error-rgb), 0.22)`,
      color: DESIGN_TOKENS.error,
      fontSize: 13,
      flexShrink: 0
    },
    reconnect_btn: {
      padding: `6px 14px`,
      background: DESIGN_TOKENS.error,
      border: `none`,
      borderRadius: 8,
      color: DESIGN_TOKENS.on_primary,
      fontSize: 12,
      fontWeight: 500,
      cursor: `pointer`
    },
    team_banner: {
      display: `flex`,
      alignItems: `center`,
      gap: 10,
      padding: `6px 14px`,
      background: `rgba(var(--sessionDae-primary-rgb), 0.10)`,
      borderBottom: `1px solid rgba(var(--sessionDae-primary-rgb), 0.25)`,
      color: DESIGN_TOKENS.ink,
      fontSize: 13,
      flexShrink: 0
    },
    team_banner_label: {
      color: DESIGN_TOKENS.primary,
      fontWeight: 600
    },
    team_banner_name: {
      fontWeight: 600
    },
    team_banner_overflow: {
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 12,
      marginLeft: 4
    },
    team_banner_exit: {
      marginLeft: `auto`,
      padding: `4px 12px`,
      background: DESIGN_TOKENS.primary,
      border: `none`,
      borderRadius: 8,
      color: DESIGN_TOKENS.on_primary,
      fontSize: 12,
      cursor: `pointer`
    }
  },
  PrimaryRgb_c = {
    main: {
      flex: 1,
      display: `flex`,
      overflow: `hidden`,
      minHeight: 0
    },
    version_line: {
      display: `flex`,
      alignItems: `center`,
      gap: 6,
      padding: `4px 12px`,
      background: DESIGN_TOKENS.canvas_parchment,
      flexShrink: 0
    },
    version_text: {
      fontSize: 11,
      color: DESIGN_TOKENS.ink_muted_48
    }
  },
  PrimaryRgb_l = 5e3;

// ── 跨模块可变绑定的 setter（ESM 导出是实时绑定：其它模块通过 setter 赋值，读取导入的绑定即可看到新值）。
export function Set_Connection_480_d2(value) { Connection_480_d2 = value; return value; }
