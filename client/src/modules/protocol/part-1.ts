// sessionDae/client/src/modules/protocol/part-1.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：protocol — 协议辅助：WebSocket 消息常量/校验器、运行投影（run projection）、错误/中断文案常量。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { useAssistantStore } from "../assistant/part-1.ts";
import { Helper_46_we, useAuthGateStore, useAuthStore } from "../auth/part-1.ts";
import { Composer_448_hv, DialogDraft2, Helper_120_ti, Helper_36_I, Helper_39_e, Helper_465_gy, RestoreApplied_fv, RetryConfirm_, SendInterrupt_de, SendInterrupt_me, useUploadStore } from "../composer/part-1.ts";
import { Dialogs_230_Cc, Dialogs_230_Sc, Dialogs_230_wc, Helper_231_Tc, useDialogStore } from "../dialogs/part-1.ts";
import { Helper_37_L, Helper_38_ge, Helper_44_Se, Helper_51_nt } from "../feedback/part-1.ts";
import { Helper_113_xr, Nodes_214_B, useNodesStore } from "../nodes/part-1.ts";
import { SessionRename_3 } from "../sessions/part-1.ts";
import { useUiPrefsStore, useUiPrefsUpdateStore } from "../settings/part-1.ts";
import { Helper_105_pr, Helper_160_wa, Helper_162_Ea, Helper_163_eo, Helper_166_ro, Helper_167_io, Helper_201_hs, Helper_33_ae, Helper_45_Ce, Helper_49_et, Helper_50_tt, Helper_68_yt, Helper_69_St, Helper_70_Ct, Helper_75_nn, RandomUuid_, Util_109_r, Util_40_ve } from "../shared/part-1.ts";
import { Helper_460_oy, Helper_461_sy, Helper_472_t2, Helper_489_b2, Helper_491_w2, Set_Util_455_ty, Set_Util_490_x2, Util_455_ey, Util_455_ty, Util_474_i2, Util_474_r2, Util_490_C2, Util_490_S2, Util_490_x2 } from "../shared/part-2.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { ClientInterests_2, CreateStore_, GetSessionMapEntry_, Helper_119_ei, Helper_124_ai, Helper_165_no, Helper_168_ao, Helper_169_oo, Helper_215_ac, Helper_217_sc, Helper_271_nd, Helper_456_ny, Helper_471_e2, Helper_475_a2, Helper_476_o2, Helper_477_s2, Helper_479_l2, Helper_486_2, Helper_488_y2, Helper_493_E2, Helper_495_t4, Helper_89_wn, SessionMapStore_, Store_220_dc, useAgentsStore, useConnectionStore, usePaneLayoutStore, useSessionStore, useSetProvidersStore, useTeamsStore } from "../store/part-1.ts";
import { Helper_464_hy, useServerHelloStore, useUpdateStore } from "../transcript/part-1.ts";
import { Transcript_1027_R } from "../transcript/part-3.ts";
import { Helper_112_br, WorkspaceDirectory_ } from "../workspace/part-1.ts";

// ── VariableDeclaration · RUN_PROJECTION_FIELDS
var RUN_PROJECTION_FIELDS = [`runOwner`, `runVersion`, `runId`, `runAliases`, `pendingSubmissionIds`, `interruptMode`];

// ── FunctionDeclaration · Helper_27_ee
export function Helper_27_ee(e) {
  return e == null || typeof e.run_owner != `string` || typeof e.run_version != `number` ? {} : {
    runOwner: e.run_owner,
    runVersion: e.run_version,
    runId: typeof e.run_id == `string` ? e.run_id : null,
    runAliases: Array.isArray(e.run_aliases) ? e.run_aliases : [],
    pendingSubmissionIds: Array.isArray(e.pending_submission_ids) ? e.pending_submission_ids : [],
    interruptMode: e.interrupt_mode === `semantic` || e.interrupt_mode === `legacy` ? e.interrupt_mode : `unknown`
  };
}

// ── FunctionDeclaration · Helper_28_F
function Helper_28_F(e) {
  return typeof e.runOwner == `string` && typeof e.runVersion == `number`;
}

// ── FunctionDeclaration · Helper_29_te
function Helper_29_te(e, t) {
  return e == null || !Helper_28_F(e) || !Helper_28_F(t) ? !1 : e.runOwner === t.runOwner && t.runVersion < e.runVersion;
}

// ── FunctionDeclaration · Helper_30_ne
export function Helper_30_ne(e, t) {
  if (e == null) return t;
  let n = {
    ...t
  };
  if (!Helper_28_F(t) || Helper_29_te(e, t)) for (let t of RUN_PROJECTION_FIELDS) e[t] === void 0 ? delete n[t] : n[t] = e[t];
  return Helper_29_te(e, t) && `status` in n && (n.status = e.status), n;
}

// ── FunctionDeclaration · Helper_31_re
export function Helper_31_re(e) {
  return e.status === `running` && e.interruptMode === `semantic` && e.runOwner && typeof e.runVersion == `number` && e.runId === null && e.pendingSubmissionIds?.length === 0 && e.runAliases?.length === 0 ? `idle` : e.status;
}

// ── FunctionDeclaration · Helper_32_ie
export function Helper_32_ie(e) {
  if (!e) return null;
  let t = Helper_31_re(e);
  return t === e.status ? e : {
    ...e,
    status: t
  };
}

// ── FunctionDeclaration · Helper_41_ye
export function Helper_41_ye(e, t, n) {
  return e == null || t == null || !Helper_33_ae(e.status) || n >= t.at + 5e3 ? !1 : t.run_owner === (e.runOwner ?? ``) && (e.runVersion ?? null) === t.run_version;
}

// ── FunctionDeclaration · Helper_42_be
function Helper_42_be(e, t) {
  let n = e.runOwner ?? ``;
  if (t != null && t.run_owner === n) {
    let r = t.submission_id,
      i = e.runAliases?.find(e => e.submission_id === r);
    if (i != null) return {
      run_owner: n,
      run_id: i.turn_id
    };
    if (e.pendingSubmissionIds?.includes(r) || (e.runVersion ?? null) === t.run_version) return {
      run_owner: n,
      run_id: SendInterrupt_de + r
    };
  }
  return {
    run_owner: n,
    run_id: e.runId ?? ``
  };
}

// ── FunctionDeclaration · Helper_43_xe
export function Helper_43_xe(e) {
  return e == null ? !1 : e.status === `running` || e.status === `idle` && (e.pendingSubmissionIds?.length ?? 0) > 0;
}

// ── FunctionDeclaration · Helper_47_Te
function Helper_47_Te(e, t) {
  let n = e.pending_seen;
  if (!Helper_33_ae(t.status) || typeof t.runOwner == `string` && e.run_owner !== `` && t.runOwner !== e.run_owner) return {
    state: `ended`,
    pending_seen: n
  };
  let r = t.status === `running`;
  if (e.run_id.startsWith(`pending:`)) {
    let i = e.run_id.slice(8),
      a = t.runAliases?.find(e => e.submission_id === i);
    return a == null ? t.pendingSubmissionIds?.includes(i) ? {
      state: `live`,
      pending_seen: !0
    } : {
      state: n ? `ended` : `unknown`,
      pending_seen: n
    } : (n = !0, {
      state: r && t.runId === a.turn_id ? `live` : `ended`,
      pending_seen: n
    });
  }
  return !r || t.runId != null && t.runId !== e.run_id ? {
    state: `ended`,
    pending_seen: n
  } : e.run_id === `` || t.runId == null ? {
    state: `unknown`,
    pending_seen: n
  } : {
    state: `live`,
    pending_seen: n
  };
}

// ── FunctionDeclaration · Helper_48_Ee
function Helper_48_Ee(e, t, n, r) {
  let i = e.phase === `waiting_conn`;
  if (t == null) return Helper_38_ge(i ? Helper_36_I(`ended`, r, SendInterrupt_me) : null);
  let {
      state: a,
      pending_seen: o
    } = Helper_47_Te(e, t),
    s = o === e.pending_seen ? e : {
      ...e,
      pending_seen: o
    };
  if (a === `ended`) return Helper_38_ge(i ? Helper_36_I(`ended`, r, SendInterrupt_me) : null);
  if (!i || !n) return Helper_37_L(s);
  let c = typeof t.runOwner == `string` && t.runOwner === e.run_owner;
  return a === `live` && c ? {
    intent: {
      ...s,
      phase: `sending`,
      send_deadline: Helper_39_e(s, r)
    },
    send: !0,
    feedback: null
  } : Helper_38_ge(Helper_36_I(`unconfirmed`, r));
}

// ── FunctionDeclaration · Helper_96_ir
export function Helper_96_ir(e, t) {
  return e ? t.some(t => (t.id === e.live.child || e.parked?.some(e => e.live.child === t.id)) && function (e) {
    return Helper_43_xe(Helper_32_ie(e ?? null));
  }(t)) : !1;
}

// ── FunctionDeclaration · InputSubmit_
export function InputSubmit_(e, t, n, r, i, a = !1) {
  if (!n.trim()) return !1;
  let o = GetSessionMapEntry_(e.id),
    s = o?.live.child;
  if (!s || a || o?.collapsed) return RetryConfirm_(e, {
    workspace: e.workspace,
    context: Helper_68_yt(t)
  }, n, r, !0);
  let c = RandomUuid_();
  return i(s, c), r({
    type: `input-submit`,
    session_id: s,
    submission_id: c,
    text: SessionRename_3(s, n, () => Helper_68_yt(t))
  }), !0;
}

// ── FunctionDeclaration · SessionRename_
function SessionRename_(e, t = !0) {
  let n = !!e.sideParentId;
  if (!n && !Helper_69_St(e.name)) return !1;
  let r = n ? e.sideRequestId : e.name;
  if (!r) return !1;
  if (Helper_112_br(e, r, t ? Util_109_r.get(r)?.send : void 0)) return !0;
  for (let [t, i] of SessionMapStore_.getState()) {
    let a = i.live;
    if (!(a.ticket !== r || a.child || !n && i.error || e.id === t || n && e.sideParentId !== t || e.workspace !== i.origin.workspace || e.readOnly)) {
      if (Helper_105_pr(a.ticket), Helper_113_xr(a, e.id), Helper_89_wn(t, {
        ...i,
        error: void 0,
        live: {
          ...a,
          child: e.id
        }
      }), n) return !0;
      if (a.send({
        type: `session-rename`,
        session_id: e.id,
        name: Helper_70_Ct(a.question)
      }), !a.question) break;
      a.send({
        type: `session-auto-submit`,
        session_id: e.id,
        text: WorkspaceDirectory_(a.question, i.origin.context),
        submission_id: RandomUuid_()
      });
      break;
    }
  }
  return !n;
}

// ── FunctionDeclaration · Resize_
export function Resize_() {
  let [e, t] = React.useState(() => typeof window < `u` && typeof window.innerWidth == `number` ? window.innerWidth : 0);
  return React.useEffect(() => {
    if (typeof window > `u`) return;
    let e = () => t(window.innerWidth);
    return e(), window.addEventListener(`resize`, e), () => window.removeEventListener(`resize`, e);
  }, []), e;
}

// ── VariableDeclaration · useTcStore
export var useTcStore = CreateStore_(e => ({
  waking_: new Map(),
  Apply_(t) {
    let n = typeof t?.session_id == `string` ? t.session_id : ``,
      r = typeof t?.phase == `string` ? t.phase : ``;
    if (n.length !== 0 && Dialogs_230_Sc.has(r) && (Helper_231_Tc(n), e(e => {
      let i = new Map(e.waking_);
      return r === `queued` ? i.set(n, {
        submission_id: typeof t.submission_id == `string` ? t.submission_id : void 0,
        phase: r,
        at: Date.now()
      }) : i.delete(n), {
        waking_: i
      };
    }), r === `queued`)) {
      let t = setTimeout(() => {
        Dialogs_230_wc.delete(n), e(e => {
          if (!e.waking_.has(n)) return e;
          let t = new Map(e.waking_);
          return t.delete(n), {
            waking_: t
          };
        });
      }, Dialogs_230_Cc);
      Dialogs_230_wc.set(n, t);
    }
  },
  Clear_(t) {
    t && (Helper_231_Tc(t), e(e => {
      if (!e.waking_.has(t)) return e;
      let n = new Map(e.waking_);
      return n.delete(t), {
        waking_: n
      };
    }));
  }
}));

// ── VariableDeclaration · useInterruptStore
export var useInterruptStore = CreateStore_((e, t) => {
  function n(n, i) {
    let {
      intents: a,
      feedback: o
    } = t();
    if (i.intent === a[n] && i.feedback == null && !i.send) return;
    let s = {
        ...a
      },
      c = {
        ...o
      };
    i.intent ? s[n] = i.intent : delete s[n], i.feedback ? c[n] = i.feedback : i.intent && delete c[n], e({
      intents: s,
      feedback: c
    }), i.send && i.intent && function (e) {
      try {
        Util_455_ey.send({
          type: `interrupt`,
          session_id: e.session_id,
          intent_id: e.intent_id,
          ...(e.run_owner === `` ? {} : {
            run_owner: e.run_owner
          }),
          run_id: e.run_id,
          key: e.key,
          budget_ms: Helper_45_Ce(e, Util_455_ey.now())
        });
      } catch (e) {
        console.warn(`[interrupt] send failed`, e);
      }
    }(i.intent), r();
  }
  function r() {
    Util_455_ty != null && (Util_455_ey.clear_timer(Util_455_ty), Set_Util_455_ty(null));
    let {
        intents: e,
        feedback: n
      } = t(),
      r = 1 / 0;
    for (let t of Object.values(e)) r = Math.min(r, Helper_50_tt(t));
    for (let e of Object.values(n)) r = Math.min(r, e.until);
    for (let e of Object.values(t().optimistic)) r = Math.min(r, e.at + Util_40_ve);
    if (r === 1 / 0) return;
    let i = Math.max(0, r - Util_455_ey.now());
    Set_Util_455_ty(Util_455_ey.set_timer(() => {
      Set_Util_455_ty(null), t().Tick_();
    }, i));
  }
  return {
    intents: {},
    feedback: {},
    optimistic: {},
    Press(e, r) {
      let i = Helper_456_ny(e),
        a = t().optimistic[e] ?? null;
      if (!Helper_43_xe(i) && !Helper_41_ye(i, a, Util_455_ey.now())) return;
      let o = Helper_42_be(i, a);
      n(e, Helper_44_Se({
        prev: t().intents[e] ?? null,
        session_id: e,
        target: o,
        key: r,
        intent_id: Util_455_ey.new_id(),
        ws_open: Util_455_ey.is_open(),
        now: Util_455_ey.now()
      }));
    },
    NoteSubmission_(n, i) {
      let a = Helper_456_ny(n),
        o = {
          ...t().optimistic
        };
      a == null || a.status === `running` ? delete o[n] : o[n] = {
        submission_id: i,
        run_owner: a.runOwner ?? ``,
        run_version: a.runVersion ?? null,
        at: Util_455_ey.now()
      }, e({
        optimistic: o
      }), r();
    },
    ApplyAck_(e) {
      let r = t().intents[e.session_id];
      r != null && n(e.session_id, Helper_46_we(r, e, Util_455_ey.now()));
    },
    Reconcile_(e, r) {
      let i = t().intents[e];
      i != null && n(e, Helper_48_Ee(i, Helper_456_ny(e), r, Util_455_ey.now()));
    },
    OnDisconnect_() {
      let {
          intents: n
        } = t(),
        i = !1,
        a = {};
      for (let [e, t] of Object.entries(n)) a[e] = Helper_49_et(t), a[e] !== t && (i = !0);
      i && e({
        intents: a
      }), r();
    },
    Tick_() {
      let n = Util_455_ey.now(),
        {
          intents: i,
          feedback: a,
          optimistic: o
        } = t(),
        s = {
          ...i
        },
        c = {},
        l = {};
      for (let [e, t] of Object.entries(o)) t.at + 5e3 > n && (l[e] = t);
      for (let [e, t] of Object.entries(a)) t.until > n && (c[e] = t);
      for (let [e, t] of Object.entries(i)) {
        let r = Helper_51_nt(t, n);
        r.intent ? s[e] = r.intent : delete s[e], r.feedback && (c[e] = r.feedback);
      }
      e({
        intents: s,
        feedback: c,
        optimistic: l
      }), r();
    },
    Reset_() {
      Util_455_ty != null && Util_455_ey.clear_timer(Util_455_ty), Set_Util_455_ty(null), e({
        intents: {},
        feedback: {},
        optimistic: {}
      });
    }
  };
});

// ── FunctionDeclaration · HistoryRequest_
export function HistoryRequest_(e) {
  if (e.type !== `history-request`) return e;
  let t = e.request_id,
    n = typeof t == `string` && t.length > 0 ? t : `h${Date.now().toString(36)}-${Set_Util_490_x2(Util_490_x2 + 1)}`,
    r = Helper_491_w2(e.session_id, e.agent_id);
  return Util_490_C2.delete(r), Util_490_C2.size >= Util_490_S2 && Util_490_C2.delete(Util_490_C2.keys().next().value), Util_490_C2.set(r, n), {
    ...e,
    request_id: n
  };
}

// ── FunctionDeclaration · SessionList_
export function SessionList_(e, t) {
  if (typeof e.data != `string`) return;
  let n;
  try {
    n = JSON.parse(e.data);
  } catch {
    return;
  }
  let r = t.get_session_store();
  if (!(n.type === `history-reply` && Helper_493_E2(n))) try {
    switch (n.type) {
      case `input-ack`:
        t.on_input_ack?.(n);
        break;
      case `node-roster-update`:
        {
          let e = useNodesStore.getState().ApplyRosterUpdate;
          typeof e == `function` && e(n.nodes);
          break;
        }
      case `session-list`:
        r.SetSessions(Helper_168_ao(n.sessions)), Helper_488_y2(), Helper_479_l2(!1);
        break;
      case `provider-list`:
        useSetProvidersStore.getState().SetProviders(n.providers || []), Helper_271_nd();
        break;
      case `local-config-changed`:
        // 本地模式：自有配置文件 .sedae-config.yaml 被保存/手动编辑并热更新成功。
        // 通知本地配置面板刷新，并刷新登录门状态与模型列表。
        try { window.dispatchEvent(new CustomEvent(`sessionDae:local-config-changed`, { detail: n })); } catch {}
        useAuthGateStore.getState().Refresh(), useAuthStore.getState().LoadStatus({ force: !0 }), Helper_271_nd();
        break;
      case `session-created`:
        {
          let e = Helper_165_no(n.session);
          if (e.sideParentId || Helper_69_St(e.name)) {
            r.AddSession(e, !0);
            let t = Helper_489_b2(r.sessions, e.id, e.sideRequestId);
            e.sideFirstInputStatus && t && t.sideFirstInputStatus !== `delivered` && r.UpdateSession(e.id, {
              sideFirstInputStatus: e.sideFirstInputStatus
            }), !SessionRename_(e, Helper_486_2()) && e.sideParentId && Helper_488_y2();
          } else r.AddSession(e), useAgentsStore.getState().ClearAgentError();
          break;
        }
      case `session-draft`:
        typeof n.session_id == `string` && typeof n.draft == `string` && n.draft.trim() !== `` && !Helper_163_eo(n.draft) && (RestoreApplied_fv.Set(n.session_id, n.draft), Nodes_214_B.getState().BumpInputRestoreSeq_(n.session_id));
        break;
      case `structured-event`:
        for (let e of n.events ?? []) if (Helper_201_hs(n.session_id, e), Helper_464_hy(n.session_id), e.type === `system` && e.metadata?.btw != null && (Nodes_214_B.getState().ApplyBtwEvent_(n.session_id, e.metadata.btw), e.metadata.btw.phase === `end` && Helper_160_wa(n.session_id, e.metadata.btw.btw_id)), e.type === `system` && e.agent_id == null && e.metadata?.local_command?.view != null && Nodes_214_B.getState().ApplyCommandWindowEvent_(n.session_id, `rec:${e.id}`), e.type === `tui_dialog`) {
          let t = r.sessions.find(e => e.id === n.session_id);
          useDialogStore.getState().ApplyDialogEvent(n.session_id, e, t != null && Helper_33_ae(t.status)), Helper_472_t2(n.session_id, e);
        } else Helper_472_t2(n.session_id, e);
        (n.events ?? []).length > 0 && Helper_471_e2(n.session_id);
        break;
      case `dialog-state`:
        useDialogStore.getState().ApplyDialogState(n.session_id, n.request_id);
        break;
      case `agent-reconcile-reply`:
        Nodes_214_B.getState().ApplyAgentReconcile(n.session_id, n.agents ?? []);
        break;
      case `history-source`:
        n.source === `archive` && typeof n.session_id == `string` && typeof n.agent_id == `string` && Store_220_dc.getState().MarkAgentFromArchive(n.session_id, n.agent_id);
        break;
      case `history-reply`:
        typeof n.agent_id == `string` && n.agent_id !== `` ? (Nodes_214_B.getState().PrependHistoryEvents(n.session_id, n.events ?? []), Store_220_dc.getState().ApplyReplyAgent_(n.session_id, n.agent_id, n, Helper_217_sc(n.session_id, n.agent_id).length)) : (Nodes_214_B.getState().PrependHistoryEvents(n.session_id, n.events ?? []), Store_220_dc.getState().ApplyReply(n.session_id, n, Helper_215_ac(n.session_id).length));
        break;
      case `session-snapshot`:
        {
          let e = n.session.id;
          if (Helper_477_s2(e), !r.AcceptSnapshotSeq(e, n.snapshot_seq)) {
            t.clear_snapshot_timeout(e), Helper_476_o2(e, !0);
            break;
          }
          t.clear_snapshot_timeout(e);
          let {
            features: i,
            ...a
          } = Helper_169_oo(n.session);
          r.UpdateSession(e, a), i && r.UpdateFeatures(e, i), useInterruptStore.getState().Reconcile_(e, !0);
          let o = n.structured?.session_state;
          o == null ? Nodes_214_B.getState().ClearSessionState(e) : Nodes_214_B.getState().ApplySessionState(e, o), n.shells_state == null ? Nodes_214_B.getState().ClearShellsState(e) : Nodes_214_B.getState().SetShellsState(e, n.shells_state);
          let s = Nodes_214_B.getState();
          if (n.structured) {
            s.ApplySnapshotEvents(e, n.structured.events ?? []);
            let r = Store_220_dc.getState().agent_from_archive_.get(e);
            if (r) {
              let t = new Set();
              for (let e of n.structured.events ?? []) e.agent_id != null && r.has(e.agent_id) && t.add(e.agent_id);
              for (let n of t) Store_220_dc.getState().ClearAgentFromArchive(e, n);
            }
            Util_474_r2.delete(e), Helper_475_a2(e), Store_220_dc.getState().ArmFromSnapshot(e, n.structured?.history, n.structured);
            let i = t.get_session_store().sessions.find(t => t.id === e),
              a = i != null && Helper_33_ae(i.status);
            for (let t of n.structured.events ?? []) t.type === `tui_dialog` && useDialogStore.getState().ApplyDialogEvent(e, t, a);
            if (n.structured.dialog != null) {
              let t = n.structured.dialog;
              useDialogStore.getState().ApplyDialogEvent(e, {
                id: ``,
                session_id: e,
                turn: ``,
                time: Date.now(),
                seq: 0,
                type: `tui_dialog`,
                content: {
                  ...t.payload,
                  status: `open`,
                  request_id: t.request_id,
                  kind: t.kind
                },
                metadata: {
                  source: `claude_cli`
                }
              }, a);
            } else Object.prototype.hasOwnProperty.call(n.structured, `dialog`) && useDialogStore.getState().ApplyDialogState(e, null);
            n.structured.legacy_raw === !0 ? s.SetLegacyRaw(e) : s.ClearLegacyRaw(e);
          } else Helper_476_o2(e, !0);
          break;
        }
      case `session-superseded`:
        {
          let e = n.old_session_id,
            i = n.new_session_id;
          if (t.superseded_seen.has(e) || t.superseded_seen.has(i)) {
            console.warn(`[ws] session-superseded chain detected (old=${e}, new=${i}); dropping redirect`);
            break;
          }
          t.superseded_seen.add(e), RestoreApplied_fv.Migrate(e, i), DialogDraft2.Migrate(e, i), Composer_448_hv.Migrate(e, i), useInterruptStore.getState().Reconcile_(e, !1), usePaneLayoutStore.getState().ReplaceSessionById(e, i), r.active_session_id === e && r.SetActiveSession(i), t.switch_to_session(i);
          break;
        }
      case `snapshot-unavailable`:
        {
          let e = n.session_id;
          t.clear_snapshot_timeout(e), Helper_476_o2(e, !1);
          break;
        }
      case `session-ended`:
        Helper_124_ai(n.session_id), r.UpdateSession(n.session_id, {
          status: `stopped`,
          exitCode: n.exit_code ?? null,
          pendingSchedules: []
        }), useInterruptStore.getState().Reconcile_(n.session_id, !1), useDialogStore.getState().ClearDialog(n.session_id), t.clear_snapshot_timeout(n.session_id), Helper_476_o2(n.session_id, !0), useTcStore.getState().Clear_(n.session_id);
        break;
      case `session-deleted`:
        Helper_124_ai(n.session_id), r.RemoveSession(n.session_id), useInterruptStore.getState().Reconcile_(n.session_id, !1), useTcStore.getState().Clear_(n.session_id), RestoreApplied_fv.Set(n.session_id, ``), Composer_448_hv.Clear(n.session_id), Util_474_r2.delete(n.session_id), useDialogStore.getState().ClearDialog(n.session_id), t.clear_snapshot_timeout(n.session_id), Nodes_214_B.getState().EndSnapshotPending(n.session_id);
        break;
      case `session-respawned`:
        r.UpdateSession(n.session_id, {
          status: `idle`,
          exitCode: null
        }), useSessionStore.getState().sessions.some(e => e.sideParentId === n.session_id) && Helper_488_y2(), useInterruptStore.getState().Reconcile_(n.session_id, !1), useDialogStore.getState().ClearDialog(n.session_id);
        break;
      case `input-wake`:
        {
          let e = Helper_489_b2(r.sessions, n.session_id, n.submission_id);
          if (e?.sideFirstInputStatus === `delivered` && n.phase !== `delivered`) break;
          if (useTcStore.getState().Apply_(n), e && (n.phase === `queued` || n.phase === `delivered` || n.phase === `failed`)) {
            let t = e.sideParentId ? SessionMapStore_.getState().get(e.sideParentId)?.live.firstInput : void 0;
            (n.phase !== `queued` || t?.state !== `interrupted` && t?.state !== `waiting`) && r.UpdateSession(e.id, {
              sideFirstInputStatus: n.phase === `queued` ? `pending` : n.phase
            });
          }
          (n.phase !== `failed` || Helper_486_2()) && Helper_119_ei(useSessionStore.getState().sessions, useConnectionStore.getState().Send, n.session_id, n.submission_id, n.phase);
          break;
        }
      case `session-renamed`:
        r.UpdateSession(n.session_id, {
          name: n.name,
          nameSource: n.name_source
        }), useSessionStore.getState().sessions.find(e => e.id === n.session_id)?.sideParentId && Helper_488_y2();
        break;
      case `session-updated`:
        {
          let e = n.session,
            t = Helper_489_b2(r.sessions, n.session_id, e.side_request_id),
            i = e.side_first_input_status;
          r.UpdateSession(n.session_id, {
            name: e.name,
            nameSource: e.name_source,
            lastRenamedAtCount: e.last_renamed_at_count,
            lastRenameSkipReason: e.last_rename_skip_reason,
            lastRenameSkipAt: e.last_rename_skip_at,
            ...(e.side_parent_id === void 0 ? {} : {
              sideParentId: e.side_parent_id
            }),
            ...(t && t.sideFirstInputStatus !== `delivered` && (i === `failed` || i === `pending` || i === `unknown` || i === `delivered`) ? {
              sideFirstInputStatus: i
            } : {})
          }), e.side_parent_id !== void 0 && Helper_488_y2();
          break;
        }
      case `feature-update`:
        r.UpdateFeatures(n.session_id, n.features);
        break;
      case `dispatch-event`:
        Helper_495_t4(n);
        break;
      case `attachment-update`:
        useUploadStore.getState().ApplyUpdate_(n);
        break;
      case `status`:
        n.context_tokens !== void 0 && Helper_465_gy(n.session_id, n.context_tokens), r.UpdateSession(n.session_id, {
          status: n.status,
          ...(n.context_tokens !== void 0 && {
            contextTokens: n.context_tokens
          }),
          ...(n.context_limit !== void 0 && {
            contextLimit: n.context_limit
          }),
          ...(n.cost_usd !== void 0 && {
            costUsd: n.cost_usd
          }),
          ...(n.bg !== void 0 && {
            bg: n.bg
          }),
          ...(n.cache_read !== void 0 && {
            cacheRead: n.cache_read
          }),
          ...(n.cache_creation !== void 0 && {
            cacheCreation: n.cache_creation
          }),
          ...(n.input_tokens !== void 0 && {
            inputTokens: n.input_tokens
          }),
          ...(n.output_tokens !== void 0 && {
            outputTokens: n.output_tokens
          }),
          ...(n.goal_seq !== void 0 && {
            goalSeq: n.goal_seq
          }),
          ...(n.goal !== void 0 && {
            goal: n.goal
          }),
          ...(n.pending_schedules !== void 0 && {
            pendingSchedules: Helper_166_ro(n.pending_schedules)
          }),
          ...(n.pending_dialog !== void 0 && {
            pendingDialog: Helper_167_io(n.pending_dialog)
          }),
          ...Helper_27_ee(n)
        }), useInterruptStore.getState().Reconcile_(n.session_id, !1);
        break;
      case `shells-state`:
        Nodes_214_B.getState().SetShellsState(n.session_id, n);
        break;
      case `shell-output`:
        Helper_460_oy(n);
        break;
      case `shell-kill-ack`:
        Helper_461_sy(n);
        break;
      case `interrupt-ack`:
        useInterruptStore.getState().ApplyAck_(n);
        break;
      case `session-status-snapshot`:
        for (let e of n.sessions) r.UpdateSession(e.session_id, {
          status: e.status,
          bg: e.bg,
          agents: e.agents
        });
        break;
      case `team-list-snapshot`:
        useTeamsStore.getState().SetTeams(n.teams || []);
        break;
      case `team-created`:
        useTeamsStore.getState().ApplyTeamCreated(n.team);
        break;
      case `team-dissolved`:
        useTeamsStore.getState().ApplyTeamDissolved(n.team_id);
        break;
      case `team-member-added`:
        useTeamsStore.getState().ApplyMemberAdded(n.team_id, n.member);
        break;
      case `team-lead-changed`:
        useTeamsStore.getState().ApplyLeadChanged(n.team_id, n.new_lead_agent_id, n.new_lead_session_id);
        break;
      case `team-meta-changed`:
        useTeamsStore.getState().ApplyMetaChanged(n.team_id, n.meta);
        break;
      case `team-tasks-snapshot`:
        useTeamsStore.getState().SetTeamTasks(n.team_id, n.tasks || []);
        break;
      case `team-task-updated`:
        useTeamsStore.getState().ApplyTaskUpdated(n.team_id, n.task);
        break;
      case `team-task-removed`:
        useTeamsStore.getState().ApplyTaskRemoved(n.team_id, n.task_id);
        break;
      case `ui-prefs-snapshot`:
      case `ui-prefs-changed`:
        useUiPrefsStore.getState().SetFromServer(n.prefs);
        break;
      case `agents-changed`:
        useAgentsStore.getState().FetchAgents();
        break;
      case `standby-changed`:
        useAssistantStore.getState().OnChangedHint(n.agent ?? null);
        break;
      case `standby-stream`:
        useAssistantStore.getState().OnStream(n);
        break;
      case `standby-open`:
        useAssistantStore.getState().OpenFromPet(n);
        break;
      case `server-hello`:
        useUpdateStore.getState().ApplyServerHello(n.version), useConnectionStore.setState({
          cli_backend_caps: n.cli_backend_caps ?? null
        }), useServerHelloStore.getState().ApplyHello(typeof n.build_id == `string` ? n.build_id : null), useConnectionStore.setState({
          session_filter_supported: n.session_filter === !0
        }), useConnectionStore.setState({
          wake_on_send_supported: n.wake_on_send === !0
        }), useConnectionStore.setState({
          workspace_files_supported: n.workspace_files === void 0 ? void 0 : n.workspace_files === !0,
          side_sessions_supported: n.side_sessions === void 0 ? void 0 : n.side_sessions === !0,
          local_open_supported: n.local_open === void 0 ? void 0 : n.local_open === !0
        }), useNodesStore.setState({
          dek_pending: n?.dek_pending === !0
        }), useNodesStore.setState({
          node_legacy: n?.node_legacy === !0
        }), ClientInterests_2();
        break;
      case `update-downloading`:
        useUpdateStore.getState().ApplyDownloading({
          version: n.version,
          current_version: n.current_version
        });
        break;
      case `update-download-progress`:
        useUpdateStore.getState().ApplyDownloadProgress({
          version: n.version,
          received: n.received,
          total: n.total
        });
        break;
      case `update-staged`:
        useUpdateStore.getState().ApplyStaged({
          version: n.version,
          current_version: n.current_version,
          defer_count: n.defer_count,
          staged_at: n.staged_at
        });
        break;
      case `update-countdown`:
        useUpdateStore.getState().ApplyCountdown({
          version: n.version,
          seconds_remaining: n.seconds_remaining
        });
        break;
      case `update-installing`:
        useUpdateStore.getState().ApplyInstalling({
          version: n.version
        });
        break;
      case `update-cancelled`:
        useUpdateStore.getState().ApplyCancelled({
          reason: n.reason
        });
        break;
      case `update-applied`:
        useUpdateStore.getState().ApplyApplied({
          from: n.from,
          to: n.to
        });
        break;
      case `update-install-rejected`:
        useUpdateStore.getState().ApplyInstallRejected({
          reason: n.reason
        });
        break;
      case `auto-update-scanner-disabled`:
        useUpdateStore.getState().ApplyScannerDisabled({
          reason: n.reason
        });
        break;
      case `error`:
        {
          let e = typeof n.code == `string` && n.code ? n.code : ``,
            t = (typeof n.message == `string` ? n.message : ``) || `操作失败，请重试`;
          if (typeof n.side_request_id == `string` && Helper_120_ti(t, n.side_request_id), e === `WAKE_SUBMIT_FAILED`) {
            let e = Helper_489_b2(r.sessions, n.session_id, n.submission_id);
            if (e?.sideFirstInputStatus === `delivered`) break;
            if (e?.sideParentId) {
              r.UpdateSession(e.id, {
                sideFirstInputStatus: `failed`
              }), useUiPrefsUpdateStore.getState().ShowToast(`error`, t);
              break;
            }
          }
          if (Util_474_i2.has(e) && typeof n.session_id == `string` && typeof n.text == `string` && /^\s*\/btw(?:\s|$)/i.test(n.text)) {
            let t = Nodes_214_B.getState().btw_state_.get(n.session_id);
            t?.question && Helper_162_Ea(t.question).question === Helper_162_Ea(n.text).question && e === `SUBMIT_NOT_DELIVERED` || useUiPrefsUpdateStore.getState().ShowToast(`error`, `btw 未确认送达，请先查看侧栏中的回答。`);
            break;
          }
          Util_474_i2.has(e) && typeof n.session_id == `string` && typeof n.text == `string` && n.text.length > 0 && (RestoreApplied_fv.Set(n.session_id, Helper_75_nn(n.text)), Nodes_214_B.getState().BumpInputRestoreSeq_(n.session_id)), e && useAgentsStore.getState().SetAgentError(e, typeof n.agent_name == `string` ? n.agent_name : void 0, typeof n.message == `string` ? n.message : void 0);
          let i = useNodesStore.getState().current_node_id !== null,
            a;
          if (e === `MAX_ACTIVE_SESSIONS`) {
            let e = typeof n.limit == `number` && n.limit > 0 ? n.limit : null;
            a = e == null ? `✗ 会话数已达上限，请先停止一个会话再试。` : `✗ 会话数已达上限（最多 ${e} 个），请先停止一个会话再试。`, !n.session_id && !n.side_request_id && Helper_120_ti(a);
          } else a = i && e ? `✗ 远程操作失败 (${e}): ${t}` : `✗ ${t}`;
          try {
            window.dispatchEvent(new CustomEvent(`sessionDae-ws-error`, {
              detail: { message: a, code: e, original_type: typeof n.original_type == `string` ? n.original_type : null }
            }));
          } catch {}
          useUiPrefsUpdateStore.getState().ShowToast(`error`, a);
          break;
        }
      case `canon-sync-progress`:
        {
          let e = typeof n.stage == `string` ? n.stage : ``,
            t = typeof n.detail == `string` ? n.detail : ``;
          e === `started` ? useUiPrefsUpdateStore.getState().ShowToast(`success`, `canon 配置同步中...`) : e === `completed` ? useUiPrefsUpdateStore.getState().ShowToast(`success`, `✓ canon 配置已同步`) : e === `failed` && useUiPrefsUpdateStore.getState().ShowToast(`error`, `✗ canon 同步失败${t ? `: ` + t : ``}`);
        }
    }
  } catch (e) {
    console.error(`[ws] reducer threw while handling message (type=${n?.type}, session_id=${n?.session_id ?? `n/a`})`, e);
  }
}

// ── FunctionDeclaration · InputSubmitView
export function InputSubmitView({
  goal: e,
  sid: t,
  disabled: n
}) {
  let r = useConnectionStore(e => e.status === `connected` && !e.awaiting_hello && !e.node_gate),
    i = e.checks.filter(e => e.passed).length,
    a = e.status === `paused` || e.status === `blocked`;
  function o(i, a) {
    return jsxRuntime.jsx(`button`, {
      type: `button`,
      style: {
        color: DESIGN_TOKENS.primary,
        background: `transparent`,
        border: 0,
        padding: `4px 8px`,
        cursor: `pointer`
      },
      disabled: n || !r,
      onClick: () => useConnectionStore.getState().Send({
        type: `input-submit`,
        session_id: t,
        submission_id: RandomUuid_(),
        text: [`/goal`, `@` + e.id, e.rev, i].join(` `)
      }),
      children: a
    });
  }
  return jsxRuntime.jsxs(`details`, {
    style: {
      background: DESIGN_TOKENS.tint,
      color: DESIGN_TOKENS.ink,
      padding: `7px 14px`,
      fontSize: 13,
      maxHeight: `34%`,
      overflow: `auto`,
      flexShrink: 0,
      overflowWrap: `anywhere`
    },
    children: [jsxRuntime.jsxs(`summary`, {
      style: {
        cursor: `pointer`,
        whiteSpace: `nowrap`,
        overflow: `hidden`,
        textOverflow: `ellipsis`
      },
      title: e.objective,
      children: [jsxRuntime.jsxs(`strong`, {
        style: {
          color: DESIGN_TOKENS.primary
        },
        children: [Transcript_1027_R[e.status], ` · `, i, `/`, e.checks.length]
      }), e.objective]
    }), jsxRuntime.jsxs(`p`, {
      children: [e.next, ` `, e.wake && jsxRuntime.jsxs(`time`, {
        children: [` · `, new Date(e.wake).toLocaleString()]
      })]
    }), e.pending && jsxRuntime.jsxs(`p`, {
      children: [`待对账 · `, e.pending]
    }), e.checks.map((e, t) => jsxRuntime.jsxs(`div`, {
      children: [e.passed ? `✓` : `○`, ` `, e.label, ` `, e.version && jsxRuntime.jsx(`code`, {
        children: e.version
      })]
    }, t)), e.grants.map(e => jsxRuntime.jsxs(`div`, {
      children: [jsxRuntime.jsx(`strong`, {
        children: e.action
      }), ` · `, e.quote, ` `, jsxRuntime.jsx(`small`, {
        children: e.source
      }), o(`revoke ` + e.action + ` source=` + e.source, `撤销`)]
    }, e.action)), e.status !== `done` && jsxRuntime.jsxs(`div`, {
      style: {
        marginTop: 6
      },
      children: [!e.pending && (a ? o(`resume`, `继续目标`) : o(`pause`, `暂停续跑`)), !e.pending && o(`close`, `结束目标`), jsxRuntime.jsx(`small`, {
        children: `用 /goal 查看完整记录`
      })]
    })]
  });
}

// ── FunctionDeclaration · Resize_2
export function Resize_2() {
  let [e, t] = React.useState(null);
  return React.useEffect(() => {
    let e = typeof window > `u` ? void 0 : window.visualViewport;
    if (!e) return;
    let n = () => t({
      height: e.height,
      offset_top: e.offsetTop
    });
    return n(), e.addEventListener(`resize`, n), e.addEventListener(`scroll`, n), () => {
      e.removeEventListener(`resize`, n), e.removeEventListener(`scroll`, n);
    };
  }, []), e;
}
