// sessionDae/client/src/modules/composer/part-1.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：composer — 输入与提交：输入框、附件条、模型/推理强度/权限选择器、上下文与 Token 用量表、提交控制与中断。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { Helper_226_c } from "../dialogs/part-1.ts";
import { ApiFetch, GetRemoteNodeContext_, Helper_408_h1 } from "../nodes/part-1.ts";
import { SessionDelete_ } from "../sessions/part-1.ts";
import { Model_g5, Model_h5, Model_m5 } from "../settings/part-1.ts";
import { Helper_105_pr, Helper_163_eo, Helper_178_yo, Helper_223_mc, Helper_224_hc, Helper_406_p1, Helper_407_m1, Helper_425_d0, Helper_69_xt, Helper_70_Ct, Helper_91_En, RandomUuid_, Set_Util_90_Tn, Util_104_fr, Util_109_r, Util_177_vo, Util_90_Tn } from "../shared/part-1.ts";
import { Helper_431_0, Helper_432_v0, Helper_433_y0, Helper_434_b0, Helper_436_ev, Helper_437_tv, Helper_439_rv, Helper_440_iv, Helper_441_av, Helper_445_dv, Helper_447_mv, Helper_462_py, Helper_629_p5, Helper_636_S5, Helper_654_p7, Util_435_C0, Util_435_w0, Util_435_x0, Util_462_dy, Util_655_m7 } from "../shared/part-2.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { Util_706_uC } from "../shared/part-3.ts";
import { File } from "../shared/part-4.ts";
import { CreateStore_, GetSessionMapEntry_, Helper_438_nv, Helper_89_wn, Helper_95_rr, SessionMapStore_ } from "../store/part-1.ts";
import { Helper_174_mo, Helper_175_ho, Helper_176_go, Helper_180_xo } from "../transcript/part-1.ts";
import { Confirm_, Helper_111_yr, Helper_116_wr, WorkspaceDirectory_ } from "../workspace/part-1.ts";

// ── VariableDeclaration · SendInterrupt_se, SendInterrupt_ce, SendInterrupt_le, SendInterrupt_ue, SendInterrupt_de, SendInterrupt_fe, SendInterrupt_pe, SendInterrupt_me, …
export var SendInterrupt_se = 1e4,
  SendInterrupt_ce = 3e4,
  SendInterrupt_le = 5e3,
  SendInterrupt_ue = 3e3,
  SendInterrupt_de = `pending:`,
  SendInterrupt_fe = `中断未生效,可再点一次`,
  SendInterrupt_pe = `该轮已结束,未发送中断`,
  SendInterrupt_me = `重连时该轮已结束,未发送中断`,
  SendInterrupt_he = `中断未确认,未补发`;

// ── FunctionDeclaration · Helper_36_I
export function Helper_36_I(e, t, n) {
  return {
    kind: e,
    text: n ?? (e === `failed` ? SendInterrupt_fe : e === `ended` ? SendInterrupt_pe : SendInterrupt_he),
    until: t + (e === `failed` ? SendInterrupt_le : SendInterrupt_ue)
  };
}

// ── FunctionDeclaration · Helper_39_e
export function Helper_39_e(e, t) {
  return Math.min(t + SendInterrupt_se, e.total_deadline);
}

// ── FunctionDeclaration · SessionCreate_
export function SessionCreate_(e, t, n = ``, r = ``) {
  let {
    model: i,
    thinking: a,
    effort: o,
    provider: s
  } = e.features;
  return {
    type: `session-create`,
    name: t,
    workspace: e.workspace,
    ...(e.sideParentId === null ? {
      name: Helper_70_Ct(n),
      side_parent_id: e.id,
      side_request_id: t,
      ...(n ? {
        side_first_input: WorkspaceDirectory_(n, r)
      } : {})
    } : {}),
    features: {
      model: i,
      thinking: a,
      effort: o,
      provider: s,
      bypass_permissions: !1
    }
  };
}

// ── FunctionDeclaration · Helper_98_or
export function Helper_98_or(e) {
  let t = GetSessionMapEntry_(e.id);
  if (t && !t.live.child && !t.live.draft) return !1;
  let n = t ? Helper_91_En(t).map(e => e.live === t.live && !t.collapsed ? {
    ...e,
    live: {
      ...e.live,
      open: !0
    }
  } : e) : [];
  return Helper_89_wn(e.id, {
    origin: {
      workspace: e.workspace,
      context: ``
    },
    parked: n,
    live: {
      ticket: RandomUuid_(),
      linked: e.sideParentId === null,
      question: ``,
      order: Set_Util_90_Tn(Util_90_Tn + 1),
      send: () => {},
      draft: {
        text: ``
      }
    }
  }), !0;
}

// ── FunctionDeclaration · Helper_99_sr
export function Helper_99_sr(e, t, n) {
  let r = GetSessionMapEntry_(e);
  r?.live.ticket === t && r.live.draft && Helper_89_wn(e, {
    ...r,
    live: {
      ...r.live,
      draft: {
        ...r.live.draft,
        ...n
      }
    }
  });
}

// ── FunctionDeclaration · Helper_100_cr
export function Helper_100_cr(e, t, n = !1) {
  let r = GetSessionMapEntry_(e);
  if (t && !n && r && (r.live.draft || r.live.child)) {
    let t = Helper_91_En(r).filter(e => e.live.child || e.live.draft?.text.trim()),
      n = t.find(e => e.live === r.live) ?? t[t.length - 1];
    Helper_89_wn(e, n ? {
      ...n,
      collapsed: !0,
      parked: t.filter(e => e !== n)
    } : void 0);
  } else r && Helper_89_wn(e, {
    ...r,
    collapsed: t
  });
}

// ── FunctionDeclaration · Helper_101_lr
export function Helper_101_lr(e, t) {
  let n = GetSessionMapEntry_(e);
  if (!n || !n.live.child && !n.live.draft) return;
  let r = Helper_91_En(n),
    i = r.find(e => e.live.ticket === t);
  i && Helper_89_wn(e, {
    ...n,
    ...i,
    live: {
      ...i.live,
      open: !0
    },
    parked: r.filter(e => e !== i).map(e => e.live === n.live && !n.collapsed ? {
      ...e,
      live: {
        ...e.live,
        open: !0
      }
    } : e),
    collapsed: !1
  });
}

// ── FunctionDeclaration · Helper_102_ur
export function Helper_102_ur(e, t) {
  let n = GetSessionMapEntry_(e);
  if (!n || !n.live.child && !n.live.draft) return;
  let r = Helper_91_En(n),
    i = r.find(e => e.live.ticket === t);
  if (!i) return;
  let a = r.filter(e => e !== i),
    o = a.filter(e => e.live === n.live || e.live.open),
    s = i.live === n.live ? o.find(e => e.live.order > i.live.order) ?? o[o.length - 1] : n;
  (i.live.child || i.live.draft?.text.trim()) && a.push({
    ...i,
    live: {
      ...i.live,
      open: !1
    }
  });
  let c = s ?? a[a.length - 1];
  Helper_89_wn(e, c ? {
    origin: c.origin,
    live: c.live,
    collapsed: !s,
    parked: a.filter(e => e.live !== c.live)
  } : void 0);
}

// ── FunctionDeclaration · Helper_103_dr
export function Helper_103_dr(e, t) {
  let n = GetSessionMapEntry_(e);
  if (!n) return;
  let r = t === void 0 || t === n.live.ticket,
    i = r ? n : n.parked?.find(e => e.live.ticket === t);
  if (!i) return;
  let {
    live: a
  } = i;
  !a.draft && !a.child && (Util_104_fr.has(a.ticket) || a.linked) && Helper_111_yr(a, e, i.origin.workspace), Helper_105_pr(a.ticket), r ? Helper_95_rr(e, n) : Helper_89_wn(e, {
    ...n,
    parked: n.parked?.filter(e => e !== i)
  }), a.child && a.child !== e && SessionDelete_(a.send, e, a.child, a.linked);
}

// ── FunctionDeclaration · RetryConfirm_
export function RetryConfirm_(e, t, n, r, i = !1, a) {
  let o = e.id;
  if (!e.workspace || e.readOnly || e.cliBackendId === `pi` || e.sideParentId) return !1;
  let s = GetSessionMapEntry_(o);
  if (s && !s.live.draft && !s.error && !(i && s.live.child)) return !1;
  let c = s && (s.live.child || s.live.draft?.text.trim() && !a) ? Helper_91_En(s).map(e => e.live === s.live && !s.collapsed ? {
      ...e,
      live: {
        ...e.live,
        open: !0
      }
    } : e) : s?.parked,
    l = e.sideParentId === null,
    u = l && s?.error && s.live.linked && !s.live.child && s.live.question === n,
    d = u ? s.live.ticket : l ? RandomUuid_() : Helper_69_xt();
  return u && (t = s.origin, Util_109_r.delete(s.live.ticket)), Helper_89_wn(o, {
    origin: t,
    parked: c,
    live: {
      ticket: d,
      linked: l,
      question: n,
      send: r,
      initial: a,
      order: s?.live.draft && a ? s.live.order : Set_Util_90_Tn(Util_90_Tn + 1),
      firstInput: l && n ? {
        state: `waiting`
      } : void 0
    }
  }), Util_104_fr.set(d, setTimeout(() => Confirm_(o, d, `未收到创建确认，请检查连接后重试。`), 2e4)), r(SessionCreate_(e, d, n, t.context)), !0;
}

// ── FunctionDeclaration · Helper_115_Cr
export function Helper_115_Cr() {
  for (let e of Util_109_r.values()) e.deleting = void 0;
  for (let e of SessionMapStore_.getState().values()) for (let {
    live: t
  } of Helper_91_En(e)) t.firstInput?.state === `waiting` && (t.firstInput.state = `interrupted`);
  Helper_120_ti(`连接已断开，请重新连接后核对 btw。`);
}

// ── FunctionDeclaration · Helper_117_Tr
export function Helper_117_Tr(e, t, n, r) {
  !e.firstInput || n.sideRequestId !== e.ticket || !Helper_116_wr(t, n) || e.child && e.child !== n.id || (n.sideFirstInputStatus === `delivered` && (e.firstInput.state = `finished`), e.firstInput.state === `interrupted` && n.sideFirstInputStatus === `failed` && (e.firstInput.state = `waiting`, r({
    ...SessionCreate_(t, e.ticket),
    side_retry_session_id: n.id
  })));
}

// ── FunctionDeclaration · Helper_120_ti
export function Helper_120_ti(e, t) {
  for (let [n, r] of SessionMapStore_.getState()) r.live.draft || r.live.child || r.error || t && r.live.ticket !== t || Confirm_(n, r.live.ticket, e);
}

// ── FunctionDeclaration · Helper_126_ci
export function Helper_126_ci(e) {
  let t = [];
  for (let [n, r] of e) {
    let e = Helper_91_En(r).flatMap(e => e.live.child ? [e.live.child] : []);
    e.length && t.push({
      parent: n,
      children: e,
      selected: r.live.child,
      collapsed: !!r.collapsed || !!r.live.draft
    });
  }
  return JSON.stringify(t);
}

// ── FunctionDeclaration · Helper_179_bo
export function Helper_179_bo(e, t, n) {
  let r = Helper_175_ho(t);
  if (r === null) return [...e, t];
  let i = n === void 0 ? Helper_176_go(e, r) : n;
  if (i === -1) return t.status === `complete` ? e : [...e, {
    ...t,
    status: `streaming`,
    last_activity: t.time,
    content: {
      text: t.content.text ?? ``,
      thinking: t.content.thinking ?? ``
    }
  }];
  let a = e[i],
    o = Math.max(a.last_activity ?? a.time, t.time),
    s = e.slice();
  return t.status === `complete` ? (s[i] = {
    ...a,
    status: `complete`,
    complete_seen: !0,
    last_activity: o
  }, s) : (s[i] = {
    ...a,
    status: a.complete_seen === !0 || a.status === `complete` ? `complete` : `streaming`,
    last_activity: o,
    content: {
      text: (a.content.text ?? ``) + (t.content.text ?? ``),
      thinking: (a.content.thinking ?? ``) + (t.content.thinking ?? ``)
    },
    metadata: Helper_178_yo(a.metadata, t.metadata)
  }, s);
}

// ── FunctionDeclaration · Helper_181_So
export function Helper_181_So(e, t) {
  if (t.length === 0) return e;
  let n = Helper_180_xo(t);
  if (n.length === 0) return e;
  if (e.length === 0) return n;
  let r = n[n.length - 1],
    i = e[0];
  if (Helper_174_mo(r) && Helper_174_mo(i) && r.message_id === i.message_id) {
    let t = Math.max(r.last_activity ?? r.time, i.last_activity ?? i.time),
      a = r.metadata.truncated === !0 || i.metadata.truncated === !0,
      o = {
        ...r,
        last_activity: t,
        status: i.status,
        complete_seen: i.complete_seen,
        content: {
          text: (r.content.text ?? ``) + (i.content.text ?? ``),
          thinking: (r.content.thinking ?? ``) + (i.content.thinking ?? ``)
        },
        metadata: a ? {
          ...r.metadata,
          truncated: !0
        } : r.metadata
      };
    return [...n.slice(0, -1), o, ...e.slice(1)];
  }
  return [...n, ...e];
}

// ── FunctionDeclaration · Helper_182_Co
export function Helper_182_Co(e, t, n) {
  Util_177_vo.value++;
  let r = e,
    i = 0,
    a = !1;
  for (; i < t.length;) {
    let e = t[i],
      o = Helper_175_ho(e);
    if (o === null) {
      r = [...r, e], i++;
      continue;
    }
    let s = [e];
    for (i++; i < t.length;) {
      let e = t[i];
      if (Helper_175_ho(e) === o) s.push(e), i++;else break;
    }
    let c = !a && n !== void 0 ? n : Helper_176_go(r, o);
    a = !0;
    let l = null,
      u = !1,
      d = null;
    for (let e of s) if (d === null || e.id !== d) {
      if (c === -1) {
        if (e.status === `complete`) continue;
        l = {
          ...e,
          status: `streaming`,
          last_activity: e.time,
          content: {
            text: e.content.text ?? ``,
            thinking: e.content.thinking ?? ``
          }
        }, c = r.length, u = !0, d = e.id;
      } else {
        let t = l ?? r[c],
          n = Math.max(t.last_activity ?? t.time, e.time);
        l = e.status === `complete` ? {
          ...t,
          status: `complete`,
          complete_seen: !0,
          last_activity: n
        } : {
          ...t,
          status: t.complete_seen === !0 || t.status === `complete` ? `complete` : `streaming`,
          last_activity: n,
          content: {
            text: (t.content.text ?? ``) + (e.content.text ?? ``),
            thinking: (t.content.thinking ?? ``) + (e.content.thinking ?? ``)
          },
          metadata: Helper_178_yo(t.metadata, e.metadata)
        };
      }
    }
    if (l !== null) {
      if (u) r = [...r, l];else {
        let e = r.slice();
        e[c] = l, r = e;
      }
    }
  }
  return r;
}

// ── FunctionDeclaration · Helper_184_To
export function Helper_184_To(e, t) {
  let n = t.content.text ?? ``,
    r = e.content.text ?? ``,
    i = t.content.thinking ?? ``,
    a = e.content.thinking ?? ``,
    o = e.status === `complete` || t.status === `complete` || e.complete_seen || t.complete_seen,
    s = r.startsWith(n),
    c = n.startsWith(r),
    l = o && n.length === 0,
    u = s && !l ? o ? n : n + (r.length > n.length ? r.slice(n.length) : ``) : c ? n : r,
    d = a.startsWith(i),
    f = i.startsWith(a),
    p = o && i.length === 0,
    m = d && !p ? o ? i : i + (a.length > i.length ? a.slice(i.length) : ``) : f ? i : a,
    h = e.status === `complete` || t.status === `complete` ? `complete` : `streaming`,
    g = e.complete_seen || t.complete_seen,
    _ = Math.max(e.last_activity ?? e.time, t.last_activity ?? t.time),
    v = Helper_178_yo(e.metadata, t.metadata);
  return u === r && m === a && h === e.status && g === e.complete_seen && _ === (e.last_activity ?? e.time) && v === e.metadata ? e : {
    ...e,
    status: h,
    complete_seen: g,
    last_activity: _,
    content: {
      ...e.content,
      text: u,
      thinking: m
    },
    metadata: v
  };
}

// ── VariableDeclaration · DialogDraft
var DialogDraft = `sessionDae-dialog-draft:`;

// ── VariableDeclaration · DialogDraft2
export var DialogDraft2 = function (e) {
  let t = Helper_224_hc(e),
    n = new Map(),
    r = new Map(),
    i = e => {
      let t = r.get(e);
      if (t !== void 0) {
        r.delete(e);
        try {
          clearTimeout(t);
        } catch {}
      }
    },
    a = e => {
      if (t === null) return;
      let r = n.get(e);
      try {
        r === void 0 ? t.removeItem(DialogDraft + e) : t.setItem(DialogDraft + e, r);
      } catch {}
    },
    o = e => {
      if (t === null) return;
      i(e);
      let n = setTimeout(() => {
          r.delete(e), a(e);
        }, 150),
        o = n.unref;
      typeof o == `function` && o.call(n), r.set(e, n);
    },
    s = () => {
      for (let e of [...r.keys()]) i(e), a(e);
    };
  (() => {
    if (t !== null) try {
      if (typeof globalThis.addEventListener != `function`) return;
      globalThis.addEventListener(`pagehide`, s);
    } catch {}
  })();
  let c = e => {
    if (i(e), n.delete(e), t !== null) try {
      t.removeItem(DialogDraft + e);
    } catch {}
  };
  function l(e) {
    if (t !== null) try {
      return t.getItem(`sessionDae-dialog-draft:` + e) ?? void 0;
    } catch {}
  }
  return {
    Get: e => {
      let t = n.get(e) ?? l(e);
      if (t === void 0) return null;
      let r = Helper_223_mc(t);
      return r === null || Date.now() - r.ts > 6048e5 ? (c(e), null) : r;
    },
    Set: (e, t) => {
      let r = JSON.stringify(t);
      n.set(e, r), o(e);
    },
    Clear: c,
    Migrate: (e, r) => {
      if (e === r) return;
      let o = n.get(e) ?? l(e);
      if (i(e), o !== void 0 && (i(r), n.set(r, o), a(r)), n.delete(e), t !== null) try {
        t.removeItem(DialogDraft + e);
      } catch {}
    },
    ClearAll: () => {
      for (let e of r.values()) try {
        clearTimeout(e);
      } catch {}
      if (r.clear(), n.clear(), t !== null) try {
        let e = [];
        for (let n = 0; n < t.length; n += 1) {
          let r = t.key(n);
          r !== null && r.startsWith(`sessionDae-dialog-draft:`) && e.push(r);
        }
        for (let n of e) t.removeItem(n);
      } catch {}
    }
  };
}();

// ── FunctionDeclaration · Helper_229_bc
export function Helper_229_bc(e, t) {
  if (t.open === void 0) return;
  let n = t.selections ?? [],
    r = t.other_input ?? ``;
  n.length === 0 && r === `` ? DialogDraft2.Clear(e) : DialogDraft2.Set(e, {
    rid: t.open.request_id,
    view_key: Helper_226_c(t.open.payload),
    selections: n,
    other_input: r,
    ts: Date.now()
  });
}

// ── VariableDeclaration · ApiAttachmentsDelete_ov, useUploadStore, ApiAttachmentsDelete_cv
export var ApiAttachmentsDelete_ov = null,
  useUploadStore = CreateStore_((e, t) => {
    function n() {
      return ApiAttachmentsDelete_ov ?? function (e) {
        return ApiAttachmentsDelete_ov = e, e.catch(() => {
          ApiAttachmentsDelete_ov === e && (ApiAttachmentsDelete_ov = null);
        }), e;
      }(import(`../workspace/attachment-upload.ts`));
    }
    async function r() {
      let e = t().status_fn_;
      if (e) return e;
      let r = await n();
      return (e, n) => r.QueryUploadStatus(e, n, t().fetch_fn_);
    }
    function i(n, r) {
      if (r.upload_id != null && Util_435_w0.has(r.upload_id)) return;
      let i = t();
      e({
        registries_: new Map(i.registries_).set(n, Helper_440_iv(i.registries_.get(n) ?? [], r))
      });
    }
    function a(n, r) {
      let i = t(),
        a = i.registries_.get(n);
      a && e({
        registries_: new Map(i.registries_).set(n, a.filter(e => e.id !== r))
      });
    }
    function o(n, r) {
      let i = t().pending_on_done_.get(n);
      i && (clearTimeout(i.timer), e(e => {
        let t = new Map(e.pending_on_done_);
        t.delete(n);
        let r = new Map(e.files_);
        return r.delete(n), {
          pending_on_done_: t,
          files_: r
        };
      }), i.on_done(r));
    }
    function s(n) {
      let r = t(),
        i = n.filter(e => e != null && r.pending_on_done_.has(e));
      if (i.length !== 0) {
        for (let e of i) {
          let t = r.pending_on_done_.get(e);
          clearTimeout(t.timer);
        }
        e(e => {
          let t = new Map(e.pending_on_done_),
            n = new Map(e.files_);
          for (let e of i) t.delete(e), n.delete(e);
          return {
            pending_on_done_: t,
            files_: n
          };
        });
      }
    }
    function c(t, n, r) {
      e(e => {
        let i = e.uploads_.get(t);
        if (!i) return {};
        let a = i.findIndex(e => e.upload_id === n);
        if (a === -1) return {};
        let o = i.slice();
        return o[a] = {
          ...i[a],
          ...r
        }, {
          uploads_: new Map(e.uploads_).set(t, o)
        };
      });
    }
    async function l(n) {
      let r = (Util_435_C0.get(n) ?? 0) + 1;
      Util_435_C0.set(n, r);
      let i = () => (Util_435_C0.get(n) ?? 0) !== r;
      try {
        let r = await t().fetch_fn_(`/api/attachments?session_id=${encodeURIComponent(n)}`);
        if (i()) return;
        if (!r.ok) throw Error(`HTTP ${r.status}`);
        let a = await r.json();
        if (i()) return;
        let s = Array.isArray(a?.attachments) ? a.attachments : [];
        e(e => ({
          registries_: new Map(e.registries_).set(n, s),
          loaded_: new Set(e.loaded_).add(n),
          inflight_: Helper_437_tv(e.inflight_, n)
        }));
        for (let e of s) e.upload_id && !Helper_439_rv(e) && o(e.upload_id, e);
      } catch {
        if (i()) return;
        e(e => ({
          inflight_: Helper_437_tv(e.inflight_, n)
        }));
      }
    }
    function u(n, r, i, a) {
      if (Util_435_w0.has(r)) return;
      let o = Helper_441_av(i, r, t().files_.get(r)),
        s = Helper_439_rv(o),
        c = s ? function (e, t) {
          return e.find(e => e.upload_id === t && !Helper_439_rv(e));
        }(t().registries_.get(n) ?? [], o.upload_id) : void 0,
        l = s && a != null && c == null;
      if (l) {
        let e = t().pending_on_done_.get(o.upload_id);
        e != null && clearTimeout(e.timer);
      }
      let u = l ? setTimeout(() => void d(o.upload_id), Util_435_x0) : null,
        f = l ? Date.now() : 0;
      e(e => {
        let t = (e.uploads_.get(n) ?? []).filter(e => e.upload_id !== r),
          i = new Map(e.uploads_);
        t.length === 0 ? i.delete(n) : i.set(n, t);
        let s = new Map(e.files_);
        l || s.delete(r);
        let c = Helper_440_iv(e.registries_.get(n) ?? [], o),
          d = e.pending_on_done_;
        return l && (d = new Map(d)).set(o.upload_id, {
          session_id: n,
          on_done: a,
          parked_at: f,
          timer: u
        }), {
          uploads_: i,
          files_: s,
          registries_: new Map(e.registries_).set(n, c),
          pending_on_done_: d
        };
      }), a && (s ? c && a(c) : a(o));
    }
    async function d(e) {
      let n = t().pending_on_done_.get(e);
      n != null && (await t().ForceRefresh_(n.session_id), t().pending_on_done_.has(e) && f(e, n.session_id));
    }
    function f(n, r) {
      let i = t().pending_on_done_.get(n);
      if (i == null) return;
      clearTimeout(i.timer);
      let a = t().files_.get(n),
        o = a?.file.size ?? 0;
      e(e => {
        let t = new Map(e.pending_on_done_);
        t.delete(n);
        let i = (e.registries_.get(r) ?? []).filter(e => !(e.id === n && Helper_439_rv(e))),
          s = [...(e.uploads_.get(r) ?? []), {
            upload_id: n,
            display_name: a?.file.name ?? n,
            received: o,
            total: o,
            failed: !0,
            error_reason: `服务端未确认本次上传完成`
          }];
        return {
          pending_on_done_: t,
          registries_: new Map(e.registries_).set(r, i),
          uploads_: new Map(e.uploads_).set(r, s)
        };
      });
    }
    function p(e, r, i, a, o) {
      let s = function (e, t, n) {
          return {
            upload_id: t,
            on_progress: n => c(e, t, {
              received: n
            }),
            on_done: r => {
              Helper_432_v0(e, t), u(e, t, r, n);
            },
            on_error: (n, r) => {
              Helper_432_v0(e, t), c(e, t, {
                failed: !0,
                error_reason: r
              });
            }
          };
        }(e, i, a),
        l = t => c(e, i, {
          failed: !0,
          error_reason: t != null && t instanceof Error && /dynamically imported module|module script/i.test(t.message) ? `页面已更新,请刷新后重试` : `上传中断,请重试`
        }),
        d = t().upload_fn_;
      if (d) try {
        d(e, r, s, o).catch(l);
      } catch {
        l();
      } else n().then(n => n.UploadAttachmentFile(e, r, s, t().fetch_fn_, o)).catch(l);
    }
    function m(e, n) {
      let r = t(),
        i = [...r.files_].filter(([t, n]) => n.session_id === e && !n.relpath && r.uploads_.get(e)?.some(e => e.upload_id === t && !e.failed)).map(([, e]) => e);
      for (let t of [r.pending_confirm_, ...r.pending_confirm_queue_]) t?.session_id === e && !t.folder_id && !t.relpath && i.push(t);
      return i.filter(e => e.file.size === n.size && Helper_407_m1(e.file.name) === Helper_407_m1(n.name));
    }
    function h(e, n) {
      return (t().registries_.get(e) ?? []).filter(e => !e.relpath && e.size === n.size && e.content_type === Helper_407_m1(n.name) && !Helper_439_rv(e));
    }
    async function g(e, t) {
      let n = await Helper_406_p1(t);
      for (let r of m(e, t)) if ((await Helper_406_p1(r.file)) === n && m(e, t).some(e => e.file === r.file)) return !0;
      for (let r of h(e, t)) if ((await Helper_408_h1(e, r)) === n) return h(e, t).find(e => e.id === r.id);
    }
    function _(t, n, r, i = !1, a) {
      let o = a?.reuse_upload_id ?? RandomUuid_();
      e(e => {
        let s = {
          files_: new Map(e.files_).set(o, {
            session_id: t,
            file: n,
            on_done: r,
            ...(a?.relpath == null ? {} : {
              relpath: a.relpath
            }),
            ...(a?.root == null ? {} : {
              root: a.root
            }),
            ...(a?.root_token == null ? {} : {
              root_token: a.root_token
            }),
            ...(a?.folder_id == null ? {} : {
              folder_id: a.folder_id
            })
          }),
          uploads_: new Map(e.uploads_).set(t, [...(e.uploads_.get(t) ?? []), {
            upload_id: o,
            display_name: n.name,
            received: 0,
            total: n.size,
            failed: !1,
            ...(a?.relpath == null ? {} : {
              relpath: a.relpath
            }),
            ...(a?.folder_id == null ? {} : {
              folder_id: a.folder_id
            })
          }])
        };
        if (i) {
          let t = e.pending_confirm_queue_;
          s.pending_confirm_ = t.length > 0 ? t[0] : null, s.pending_confirm_queue_ = t.slice(1);
        }
        return s;
      }), (async () => {
        try {
          let e = await Helper_425_d0(n);
          Helper_431_0(t, {
            upload_id: o,
            fingerprint: e,
            relpath: a?.relpath ?? null,
            filename: n.name,
            size: n.size,
            chunk_bytes: 0,
            updated_at: Date.now()
          });
        } catch {}
      })(), p(t, n, o, r, {
        resume: a?.reuse_upload_id != null,
        ...(a?.relpath == null ? {} : {
          relpath: a.relpath
        }),
        ...(a?.root == null ? {} : {
          root: a.root
        }),
        ...(a?.root_token == null ? {} : {
          root_token: a.root_token
        })
      });
    }
    async function v(t, n, r) {
      let i = Helper_433_y0(t).filter(e => e.filename === n.name && e.size === n.size),
        a = null;
      if (i.length > 0) try {
        let e = Helper_434_b0(t, await Helper_425_d0(n));
        e != null && (a = {
          upload_id: e.upload_id,
          relpath: e.relpath
        });
      } catch {}
      let o = GetRemoteNodeContext_();
      if (o.remote) {
        let i = await y(t, o.machine_id);
        if (i !== `new`) {
          let o = i === `old` ? `对方节点版本过旧,请让对方升级后再传` : `无法连接对方节点,请稍后重试或让对方升级`,
            s = a?.upload_id ?? RandomUuid_();
          e(e => ({
            uploads_: new Map(e.uploads_).set(t, [...(e.uploads_.get(t) ?? []).filter(e => e.upload_id !== s), {
              upload_id: s,
              display_name: n.name,
              received: 0,
              total: n.size,
              failed: !0,
              error_reason: o,
              ...(r?.relpath == null ? {} : {
                relpath: r.relpath
              }),
              ...(r?.folder_id == null ? {} : {
                folder_id: r.folder_id
              })
            }])
          }));
          return;
        }
      }
      _(t, n, r?.on_done, !1, {
        relpath: r?.relpath ?? a?.relpath ?? void 0,
        root: r?.root,
        root_token: r?.root_token,
        folder_id: r?.folder_id,
        ...(a == null ? {} : {
          reuse_upload_id: a.upload_id
        })
      });
    }
    async function y(r, i) {
      let a = i ?? `__default__`,
        o = t().caps_cache_.get(a);
      if (o != null) return o;
      if (t().caps_probing_.has(a)) {
        let e = Date.now() + 5e3;
        for (; Date.now() < e;) {
          await new Promise(e => setTimeout(e, 50));
          let e = t().caps_cache_.get(a);
          if (e != null) return e;
          if (!t().caps_probing_.has(a)) break;
        }
        return t().caps_cache_.get(a) ?? `unreachable`;
      }
      e(e => ({
        caps_probing_: new Set(e.caps_probing_).add(a)
      }));
      let s = `unreachable`;
      try {
        let e = RandomUuid_(),
          i = await (await n()).QueryUploadStatusEx_(r, e, t().fetch_fn_);
        s = i.caps == null ? `old` : i.caps.b64_passthrough === !0 ? `new` : `old`;
      } catch {
        s = `unreachable`;
      }
      return e(e => {
        let t = new Map(e.caps_cache_);
        t.set(a, s);
        let n = new Set(e.caps_probing_);
        return n.delete(a), {
          caps_cache_: t,
          caps_probing_: n
        };
      }), s;
    }
    function b(e, t, n) {
      let r = n?.folder_id ?? `folder-${RandomUuid_()}`;
      for (let {
        file: i,
        relpath: a
      } of t.files) v(e, i, {
        on_done: n?.on_done,
        relpath: a,
        root: t.root,
        root_token: t.root_token,
        folder_id: r
      });
    }
    return {
      registries_: new Map(),
      uploads_: new Map(),
      files_: new Map(),
      pending_confirm_: null,
      pending_confirm_queue_: [],
      pending_on_done_: new Map(),
      loaded_: new Set(),
      inflight_: new Set(),
      fetch_fn_: ApiFetch,
      upload_fn_: null,
      status_fn_: null,
      caps_cache_: new Map(),
      caps_probing_: new Set(),
      ApplyUpdate_({
        session_id: e,
        action: t,
        attachment: n
      }) {
        t === `added` ? (i(e, n), !Helper_439_rv(n) && n.upload_id && o(n.upload_id, n)) : (a(e, n.id), s([n.upload_id]));
      },
      EnsureLoaded_(n) {
        if (n.startsWith(`happy-`)) return;
        let r = t();
        if (!r.loaded_.has(n) && !r.inflight_.has(n)) {
          try {
            t().RestoreResumeRows_(n);
          } catch {}
          e({
            inflight_: new Set(r.inflight_).add(n)
          }), l(n);
        }
      },
      async ForceRefresh_(t) {
        e(e => ({
          inflight_: new Set(e.inflight_).add(t)
        })), await l(t);
      },
      BeginUpload(t, n, r) {
        if (t.startsWith(`happy-`)) return Helper_436_ev(), `relay_disabled`;
        if (Helper_438_nv(n, r?.model_id)) return `image_unsupported`;
        let i = () => {
          if (n.size > 52428800) {
            let i = r?.on_done,
              a = {
                session_id: t,
                file: n,
                ...(i == null ? {} : {
                  on_done: i
                }),
                ...(r?.folder_id == null ? {} : {
                  folder_id: r.folder_id
                }),
                ...(r?.relpath == null ? {} : {
                  relpath: r.relpath
                }),
                ...(r?.root == null ? {} : {
                  root: r.root
                }),
                ...(r?.root_token == null ? {} : {
                  root_token: r.root_token
                })
              };
            e(e => e.pending_confirm_ ? {
              pending_confirm_queue_: [...e.pending_confirm_queue_, a]
            } : {
              pending_confirm_: a
            });
          } else v(t, n, r);
        };
        return !r?.relpath && !r?.folder_id && function (e, t) {
          return typeof t.stream == `function` && t.size > 0 && (h(e, t).length > 0 || m(e, t).length > 0);
        }(t, n) ? (g(t, n).then(e => {
          e ? e !== !0 && r?.on_done?.(e) : i();
        }, i), `ok`) : (i(), `ok`);
      },
      BeginFolderUpload(t, n, r) {
        if (t.startsWith(`happy-`)) return Helper_436_ev(), `relay_disabled`;
        let i = Array.isArray(n?.files) ? n.files : [],
          a = [],
          o = [];
        for (let e of i) Helper_438_nv(e?.file, r?.model_id) ? o.push(e) : a.push(e);
        if (o.length > 0) try {
          r?.on_filter?.({
            images: o.length,
            first_name: o[0]?.file?.name ?? null
          });
        } catch {}
        if (a.length === 0) return `image_unsupported`;
        let s = a.length === i.length ? n : {
          ...n,
          files: a
        };
        if (s.files.reduce((e, t) => e + t.file.size, 0) > 52428800) {
          let n = {
            session_id: t,
            file: new File([], `${s.root_token}/ (${s.files.length} 个文件)`),
            on_done: r?.on_done,
            folder_payload: s,
            ...(r?.folder_id == null ? {} : {
              folder_id: r.folder_id
            })
          };
          return e(e => e.pending_confirm_ ? {
            pending_confirm_queue_: [...e.pending_confirm_queue_, n]
          } : {
            pending_confirm_: n
          }), `ok`;
        }
        return b(t, s, r), `ok`;
      },
      RestoreResumeRows_(n) {
        let r = Helper_433_y0(n);
        if (r.length === 0) return;
        let i = new Set((t().uploads_.get(n) ?? []).map(e => e.upload_id)),
          a = r.filter(e => !i.has(e.upload_id)).map(e => ({
            upload_id: e.upload_id,
            display_name: e.filename,
            received: 0,
            total: e.size,
            failed: !1,
            resumable: !0,
            ...(e.relpath == null ? {} : {
              relpath: e.relpath
            })
          }));
        a.length !== 0 && e(e => ({
          uploads_: new Map(e.uploads_).set(n, [...(e.uploads_.get(n) ?? []), ...a])
        }));
      },
      ConfirmUpload() {
        let n = t().pending_confirm_;
        n && (n.folder_payload == null ? _(n.session_id, n.file, n.on_done, !0, {
          ...(n.relpath == null ? {} : {
            relpath: n.relpath
          }),
          ...(n.root == null ? {} : {
            root: n.root
          }),
          ...(n.root_token == null ? {} : {
            root_token: n.root_token
          }),
          ...(n.folder_id == null ? {} : {
            folder_id: n.folder_id
          })
        }) : (e(e => ({
          pending_confirm_: e.pending_confirm_queue_.length > 0 ? e.pending_confirm_queue_[0] : null,
          pending_confirm_queue_: e.pending_confirm_queue_.slice(1)
        })), b(n.session_id, n.folder_payload, {
          on_done: n.on_done
        })));
      },
      CancelUpload() {
        t().pending_confirm_ && e(e => ({
          pending_confirm_: e.pending_confirm_queue_.length > 0 ? e.pending_confirm_queue_[0] : null,
          pending_confirm_queue_: e.pending_confirm_queue_.slice(1)
        }));
      },
      RetryUpload(e, n) {
        let i = t(),
          a = (i.uploads_.get(e) ?? []).find(e => e.upload_id === n);
        if (!a || !a.failed) return;
        let o = i.files_.get(n);
        o && o.session_id === e && (c(e, n, {
          failed: !1,
          error_reason: void 0
        }), (async () => {
          try {
            c(e, n, {
              received: await (await r())(e, n)
            });
          } catch {}
          p(e, o.file, n, o.on_done, {
            resume: !0,
            ...(o.relpath == null ? {} : {
              relpath: o.relpath
            }),
            ...(o.root == null ? {} : {
              root: o.root
            }),
            ...(o.root_token == null ? {} : {
              root_token: o.root_token
            })
          });
        })());
      },
      async RemoveRemote_(n, r) {
        let i = t(),
          o = (i.uploads_.get(n) ?? []).find(e => e.upload_id === r),
          c = (i.registries_.get(n) ?? []).find(e => e.id === r && Helper_439_rv(e));
        if (o || c) {
          Util_435_w0.add(r), e(e => {
            let t = (e.uploads_.get(n) ?? []).filter(e => e.upload_id !== r),
              i = new Map(e.uploads_);
            t.length === 0 ? i.delete(n) : i.set(n, t);
            let a = new Map(e.files_);
            return a.delete(r), {
              uploads_: i,
              files_: a
            };
          }), a(n, r), s([r]);
          try {
            let e = await t().fetch_fn_(`/api/attachments/delete`, {
              method: `POST`,
              headers: {
                "Content-Type": `application/json`
              },
              body: JSON.stringify({
                session_id: n,
                id: r
              })
            });
            e.ok || console.warn(`attachment: in-flight delete for ${r} answered HTTP ${e.status} — row already removed locally`);
          } catch (e) {
            console.warn(`attachment: in-flight delete for ${r} failed offline — row already removed locally`, e);
          }
          return;
        }
        let l = await t().fetch_fn_(`/api/attachments/delete`, {
          method: `POST`,
          headers: {
            "Content-Type": `application/json`
          },
          body: JSON.stringify({
            session_id: n,
            id: r
          })
        });
        if (!l.ok) throw Error(`HTTP ${l.status}`);
        let u = (t().registries_.get(n) ?? []).find(e => e.id === r);
        a(n, r), s([r, u?.upload_id]);
      }
    };
  }),
  ApiAttachmentsDelete_cv = [];

// ── VariableDeclaration · Draft
var Draft = `sessionDae-draft:`;

// ── VariableDeclaration · RestoreApplied_fv, RestoreApplied_pv
export var RestoreApplied_fv = function (e) {
    let t = Helper_445_dv(e),
      n = new Map(),
      r = e => {
        let r = n.get(e);
        if (r !== void 0) return r;
        if (t === null) return ``;
        try {
          let n = t.getItem(`sessionDae-draft:` + e) ?? ``;
          return Helper_163_eo(n) ? `` : n;
        } catch {
          return ``;
        }
      },
      i = (e, r) => {
        if (r === ``) {
          if (n.delete(e), t === null) return;
          try {
            t.removeItem(Draft + e);
          } catch {}
        } else if (n.set(e, r), t !== null) try {
          t.setItem(Draft + e, r);
        } catch {}
      };
    return {
      Get: r,
      Set: i,
      Migrate: (e, t) => {
        if (e === t) return;
        let n = r(e);
        i(t, n), i(e, ``);
      }
    };
  }(),
  RestoreApplied_pv = `sessionDae-restore-applied:`;

// ── VariableDeclaration · Composer_448_hv
export var Composer_448_hv = function (e) {
  let t = Helper_447_mv(e),
    n = new Map(),
    r = e => {
      let r = n.get(e);
      if (r !== void 0) return r;
      let i = [];
      if (t !== null) try {
        let n = t.getItem(RestoreApplied_pv + e),
          r = n == null ? [] : JSON.parse(n);
        Array.isArray(r) && (i = r.filter(e => typeof e == `string`));
      } catch {
        i = [];
      }
      return n.set(e, i), i;
    },
    i = (e, r) => {
      if (n.set(e, r), t !== null) try {
        r.length === 0 ? t.removeItem(RestoreApplied_pv + e) : t.setItem(RestoreApplied_pv + e, JSON.stringify(r));
      } catch {}
    },
    a = (e, t) => r(e).includes(t),
    o = (e, t) => {
      let n = r(e).filter(e => e !== t);
      n.push(t), i(e, n.slice(-64));
    },
    s = e => {
      if (n.delete(e), t !== null) try {
        t.removeItem(RestoreApplied_pv + e);
      } catch {}
    };
  return {
    Has: a,
    Add: o,
    Migrate: (e, t) => {
      if (e === t) return;
      let n = [...r(t)];
      for (let t of r(e)) n.includes(t) || n.push(t);
      i(t, n.slice(-64)), s(e);
    },
    Clear: s
  };
}();

// ── VariableDeclaration · SendInput_vv, SendInput_yv, SendInput_bv, SendInput_xv, SendInput_Sv, SendInput_Cv
export var SendInput_vv = 8e3,
  SendInput_yv = 6e4,
  SendInput_bv = `连接未就绪，草稿已保留，请恢复后手动发送。`,
  SendInput_xv = `连接不稳定，输入暂存中。`,
  SendInput_Sv = `连接不稳定，输入暂存中，暂存已满；草稿已保留，请恢复后再发送。`,
  SendInput_Cv = [`up`, `down`, `connecting`];

// ── FunctionDeclaration · Helper_452_wv
function Helper_452_wv(e) {
  if (typeof e != `object` || !e) return null;
  let t = e;
  return SendInput_Cv.includes(t.state) ? {
    state: t.state,
    reason: typeof t.reason == `string` ? t.reason : null,
    rtt_ms: typeof t.rtt_ms == `number` && Number.isFinite(t.rtt_ms) ? t.rtt_ms : null
  } : null;
}

// ── FunctionDeclaration · Helper_453_Tv
export function Helper_453_Tv(e) {
  if (typeof e != `object` || !e) return null;
  let t = e,
    n = Helper_452_wv(t.browser_webai),
    r = Helper_452_wv(t.webai_relay),
    i = Helper_452_wv(t.relay_node);
  return !n || !r || !i ? null : {
    browser_webai: n,
    webai_relay: r,
    relay_node: i
  };
}

// ── FunctionDeclaration · Helper_465_gy
export function Helper_465_gy(e, t) {
  let n = Util_462_dy.get(e);
  n && (n.tokens_growing = t > n.last_context_tokens, n.last_context_tokens = t);
}

// ── FunctionDeclaration · Helper_466_y
export function Helper_466_y(e) {
  for (let t of Array.from(Util_462_dy.keys())) e.has(t) || Util_462_dy.delete(t);
  for (let t of e) Util_462_dy.has(t) || Util_462_dy.set(t, {
    last_context_tokens: 0,
    tokens_growing: !1,
    last_structured_event_ts: Helper_462_py()
  });
}

// ── FunctionDeclaration · SessionCreate_2
export function SessionCreate_2(e) {
  let {
      name: t,
      workspace: n,
      selected_agent: r,
      selected_agent_source_workspace: i,
      selected_agent_def_cache: a,
      effective_model: o,
      thinking: s,
      bypass: c,
      provider_id: l,
      name_is_default: u,
      cli_backend_id: d,
      draft: f
    } = e,
    p = !!r,
    m = a,
    h = p && m ? {
      description: m.description ?? ``,
      body: m.body || ``,
      model: m.model ?? null,
      allowed_tools: m.allowedTools ?? null,
      disallowed_tools: m.disallowedTools ?? null
    } : void 0;
  return {
    type: `session-create`,
    name: t,
    workspace: n,
    ...(p ? {
      agent: r,
      agent_source_workspace: i,
      agent_def_cache: h
    } : {}),
    ...(d && d !== `sessionDae` ? {
      cli_backend_id: d
    } : {}),
    features: {
      bypass_permissions: c,
      model: o,
      thinking: s,
      provider: l
    },
    name_is_default: u,
    ...(typeof f == `string` && f.trim() ? {
      draft: f.trim()
    } : {})
  };
}

// ── FunctionDeclaration · MinimapActiveView
export function MinimapActiveView(e) {
  if (e.type === `leaf`) return jsxRuntime.jsx(`div`, {
    className: e.is_highlight ? `sessionDae-minimap-active` : void 0,
    style: {
      flex: 1,
      background: e.is_highlight ? DESIGN_TOKENS.primary_focus : DESIGN_TOKENS.surface_chip,
      border: `none`,
      borderRadius: 1.5,
      minWidth: 2,
      minHeight: 2
    }
  });
  let t = e.direction === `horizontal` ? `row` : `column`,
    [n, r] = e.children;
  return jsxRuntime.jsxs(`div`, {
    style: {
      display: `flex`,
      flexDirection: t,
      gap: 1,
      flex: 1
    },
    children: [jsxRuntime.jsx(`div`, {
      style: {
        flex: e.ratio,
        display: `flex`
      },
      children: MinimapActiveView(n)
    }), jsxRuntime.jsx(`div`, {
      style: {
        flex: 1 - e.ratio,
        display: `flex`
      },
      children: MinimapActiveView(r)
    })]
  });
}

// ── FunctionDeclaration · Helper_631_5
function Helper_631_5(e) {
  let t = e?.reasoning?.supported_efforts;
  return Array.isArray(t) && t.length > 0 ? t : null;
}

// ── FunctionDeclaration · Helper_632_v5
function Helper_632_v5(e) {
  let t = Helper_631_5(e);
  if (!t) return `medium`;
  let n = e?.reasoning,
    r = n?.default_effort ?? n?.default;
  if (typeof r == `string` && t.includes(r)) return r;
  if (t.includes(`medium`)) return `medium`;
  let i = t.filter(e => e !== `none` && Model_g5.includes(e));
  if (i.length > 0) {
    let e = i[0],
      t = Model_g5.indexOf(e);
    for (let n of i) {
      let r = Model_g5.indexOf(n);
      r > t && (e = n, t = r);
    }
    return e;
  }
  let a = t.filter(e => e !== `none`);
  return a.length > 0 ? a[a.length - 1] : `none`;
}

// ── FunctionDeclaration · Helper_633_y5
function Helper_633_y5(e, t) {
  let n = (t || ``).trim();
  return n && function (e, t) {
    let n = Helper_631_5(e);
    return n ? n.includes(t) : Model_h5.includes(t);
  }(e, n) ? n : Helper_632_v5(e);
}

// ── FunctionDeclaration · Helper_634_b5
export function Helper_634_b5(e) {
  let t = e?.model_default_effort;
  if (!t || typeof t != `object` || Array.isArray(t)) return {};
  let n = {};
  for (let [e, r] of Object.entries(t)) typeof e == `string` && e.trim() !== `` && typeof r == `string` && r.trim() !== `` && (n[e] = r);
  return n;
}

// ── FunctionDeclaration · SessionModel_
export function SessionModel_(e) {
  let t = function (e, t) {
      let n = (t || ``).trim();
      return n ? e.find(e => e && e.id === n) ?? null : null;
    }(e.models, e.model_id),
    n = Helper_636_S5(e.effort_map, e.model_id),
    r = (e.model_id || ``).trim() !== ``;
  return React.createElement(`select`, {
    style: {
      ...Composer_638_K.select,
      ...Composer_638_K.effort_select,
      ...(e.style || {})
    },
    value: Helper_633_y5(t, n),
    disabled: e.disabled || !r || e.pending,
    title: `该模型新建会话时使用的 thinking effort，修改后点击「保存」生效`,
    onChange: t => e.on_change(e.model_id, t.target.value)
  }, function (e, t) {
    let n = [...new Set(Helper_629_p5(Helper_631_5(e)))].map(e => ({
      value: e,
      label: e
    }));
    return t && n.unshift({
      value: ``,
      label: Model_m5
    }), n;
  }(t, n !== ``).map(e => React.createElement(`option`, {
    key: e.value || `__model_default__`,
    value: e.value
  }, e.label)));
}

// ── VariableDeclaration · Composer_638_K
export var Composer_638_K = {
  container: {
    display: `flex`,
    flexDirection: `column`,
    gap: 14,
    height: `100%`
  },
  columns: {
    display: `grid`,
    gridTemplateColumns: `1fr 1fr`,
    columnGap: 24,
    rowGap: 14
  },
  title_cell_l: {
    gridColumn: `1`,
    gridRow: `1`
  },
  title_cell_r: {
    gridColumn: `2`,
    gridRow: `1`
  },
  header_cell_l: {
    gridColumn: `1`,
    gridRow: `2`,
    display: `flex`,
    flexDirection: `column`,
    gap: 14
  },
  header_cell_r: {
    gridColumn: `2`,
    gridRow: `2`
  },
  main_cell_l: {
    gridColumn: `1`,
    gridRow: `3`
  },
  main_cell_r: {
    gridColumn: `2`,
    gridRow: `3`
  },
  families_cell_l: {
    gridColumn: `1`,
    gridRow: `4`,
    display: `flex`,
    flexDirection: `column`,
    gap: 14
  },
  families_cell_r: {
    gridColumn: `2`,
    gridRow: `4`
  },
  actions_cell_l: {
    gridColumn: `1`,
    gridRow: `5`
  },
  actions_cell_r: {
    gridColumn: `2`,
    gridRow: `5`
  },
  result_cell_l: {
    gridColumn: `1`,
    gridRow: `6`
  },
  result_cell_r: {
    gridColumn: `2`,
    gridRow: `6`
  },
  column_title: {
    color: DESIGN_TOKENS.ink,
    fontSize: 14,
    fontWeight: 600
  },
  hint: {
    color: DESIGN_TOKENS.ink_muted_48,
    fontSize: 12,
    lineHeight: 1.6
  },
  label: {
    display: `flex`,
    flexDirection: `column`,
    gap: 6,
    color: DESIGN_TOKENS.ink,
    fontSize: 13
  },
  model_effort_row: {
    display: `flex`,
    alignItems: `center`,
    gap: 8
  },
  select: {
    flex: 1,
    minWidth: 0,
    padding: `8px 12px`,
    border: `1px solid ${DESIGN_TOKENS.hairline}`,
    borderRadius: 8,
    fontSize: 13,
    color: DESIGN_TOKENS.ink,
    background: DESIGN_TOKENS.surface_pearl
  },
  effort_select: {
    flex: `0 0 104px`,
    width: 104
  },
  effort_placeholder: {
    flex: `0 0 104px`
  },
  actions: {
    display: `flex`,
    justifyContent: `flex-end`,
    alignItems: `center`,
    gap: 12
  },
  checkbox_row: {
    display: `flex`,
    alignItems: `center`,
    gap: 6,
    color: DESIGN_TOKENS.ink,
    fontSize: 12,
    whiteSpace: `nowrap`,
    cursor: `pointer`
  },
  checkbox: {
    accentColor: DESIGN_TOKENS.primary,
    cursor: `pointer`
  },
  submit_btn: {
    padding: `8px 20px`,
    background: DESIGN_TOKENS.primary,
    border: `none`,
    borderRadius: 9999,
    color: DESIGN_TOKENS.on_primary,
    fontSize: 13,
    cursor: `pointer`
  },
  result_ok: {
    color: DESIGN_TOKENS.success,
    fontSize: 12
  },
  result_err: {
    color: DESIGN_TOKENS.error,
    fontSize: 12
  }
};

// ── FunctionDeclaration · Helper_644_n7
export function Helper_644_n7(e) {
  let t = 0,
    n = 0,
    r = null,
    i = ``;
  for (let a of e) a.ok ? (t += 1, r === null && (r = a.id, i = a.draft ?? ``)) : n += 1;
  return {
    ok_count: t,
    fail_count: n,
    all_ok: n === 0 && t > 0,
    first_id: r,
    first_draft: i
  };
}

// ── FunctionDeclaration · Helper_645_r7
export function Helper_645_r7(e, t, n) {
  if (!t || n - t.at > 3e4) return null;
  for (let n of e) if (n === t.id) return {
    id: t.id,
    draft: t.draft
  };
  return null;
}

// ── FunctionDeclaration · Helper_656_h7
export function Helper_656_h7(e) {
  let t = e?.reasoning?.supported_efforts,
    n = (Array.isArray(t) ? t.filter(e => typeof e == `string`) : []).filter(e => Util_655_m7.includes(e));
  return n.length > 0 ? n : [...Util_655_m7];
}

// ── FunctionDeclaration · ModelSelect_
export function ModelSelect_(e) {
  let t = e.name.trim();
  if (!Helper_654_p7(t)) return {
    ok: !1,
    error: `名字只能用小写字母、数字和 . _ -（最多 64 个字符，不能以 . 结尾）`
  };
  let n = e.model.trim();
  if (n === ``) return {
    ok: !1,
    error: `请选择一个模型`
  };
  let r = e.effort.trim();
  return r !== `` && !Util_655_m7.includes(r) ? {
    ok: !1,
    error: `effort 程度不对：请从列表里选一个`
  } : {
    ok: !0,
    body: r === `` ? {
      name: t,
      model: n
    } : {
      name: t,
      model: n,
      effort: r
    }
  };
}

// ── FunctionDeclaration · Attachment_
export async function Attachment_(e) {
  if (!e.ok || !e.body) throw Error(`附件不可用`);
  let t = e.body.getReader(),
    n = new TextDecoder(),
    r = ``,
    i = Util_706_uC;
  try {
    for (;;) {
      let {
        value: e,
        done: a
      } = await t.read();
      if (a) return {
        text: r + n.decode(),
        truncated: !1
      };
      if (r += n.decode(e.subarray(0, i), {
        stream: !0
      }), (i -= e.byteLength) < 0) return await t.cancel(), {
        text: r,
        truncated: !0
      };
    }
  } finally {
    t.releaseLock();
  }
}
