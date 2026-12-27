// sessionDae/client/src/modules/nodes/part-1.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：nodes — 跨节点访问：节点列表、节点横幅、链路状态与节点选择。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { Helper_133_mi } from "../assistant/part-1.ts";
import { Helper_238_al, useAuthGateStore, useAuthStore } from "../auth/part-1.ts";
import { Helper_673_y9, OverlayRgb_f9, OverlayRgb_g9 } from "../auth/part-2.ts";
import { Helper_179_bo, Helper_181_So, Helper_182_Co } from "../composer/part-1.ts";
import { Icon, WithNameView } from "../icons/part-1.ts";
import { PrimaryRgb_x9 } from "./part-2.ts";
import { Helper_134_hi, Helper_150_la, Helper_173_po, Helper_196_us, Helper_201_hs, Helper_202_gs, Helper_205_Ss, Helper_206_Cs, Helper_207_ws, Helper_208_Ts, Helper_209_Es, Helper_211_tc, Helper_405_f1, Helper_85_hn, Util_147_aa, Util_147_oa, Util_149_ca, Util_203_bs, Util_203_s, Util_77_an, Util_83_dn, Util_83_fn, Util_92_er } from "../shared/part-1.ts";
import { Helper_671_9, Helper_672_v9, Util_535_3, Util_535_v3 } from "../shared/part-2.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { Connection_480_d2, CreateStore_, Helper_146_ia, Helper_148_sa, Helper_171_co, Set_Connection_480_d2, useConnectionStore } from "../store/part-1.ts";
import { Helper_174_mo, Helper_180_xo, Helper_185_Eo, Helper_210_ec, Helper_212_nc } from "../transcript/part-1.ts";

// ── FunctionDeclaration · Helper_78_on
function Helper_78_on(e) {
  if (typeof e != `string`) return null;
  let t = Util_77_an.exec(e);
  if (!t) return null;
  let n = t[1];
  return n.trim().length === 0 ? null : `/node/` + n;
}

// ── FunctionDeclaration · GetPathNodeId_
export function GetPathNodeId_() {
  if (typeof window > `u`) return ``;
  try {
    return Helper_78_on(window.location.pathname) ?? ``;
  } catch {
    return ``;
  }
}

// ── FunctionDeclaration · Helper_80_cn
export function Helper_80_cn(e = globalThis.location) {
  return !!e && [`127.0.0.1`, `localhost`, `[::1]`].includes(e.hostname) && !e.pathname.startsWith(`/node/`);
}

// ── FunctionDeclaration · GetCurrentNodeId_
export function GetCurrentNodeId_() {
  let e = GetPathNodeId_();
  return e === `` ? null : e.slice(6);
}

// ── FunctionDeclaration · Helper_82_un
export function Helper_82_un(e) {
  if (typeof e != `string` || !e.startsWith(`/api/`)) return e;
  let t = GetPathNodeId_();
  return t === `` ? e : t + e;
}

// ── FunctionDeclaration · Helper_84_mn
export function Helper_84_mn(e, t) {
  let n = t ?? Helper_85_hn;
  if (e === null) {
    try {
      localStorage.setItem(Util_83_fn, JSON.stringify({
        ts: Date.now()
      }));
    } catch {}
    n(`/`);
  } else {
    try {
      localStorage.removeItem(Util_83_fn);
    } catch {}
    try {
      localStorage.setItem(Util_83_dn, JSON.stringify({
        node_id: e,
        ts: Date.now()
      }));
    } catch {}
    n(`/node/${encodeURIComponent(e)}/`);
  }
}

// ── FunctionDeclaration · Helper_93_tr
export function Helper_93_tr(e, t) {
  let n = `sessionDae.side.` + GetCurrentNodeId_() + `.` + e + `.` + t;
  try {
    return localStorage.getItem(n) ?? Util_92_er.get(n);
  } catch {
    return Util_92_er.get(n);
  }
}

// ── FunctionDeclaration · Helper_94_nr
export function Helper_94_nr(e, t, n) {
  let r = `sessionDae.side.` + GetCurrentNodeId_() + `.` + e + `.` + t;
  Util_92_er.set(r, n);
  try {
    localStorage.setItem(r, n);
  } catch {}
}

// ── FunctionDeclaration · Helper_113_xr
export function Helper_113_xr(e, t) {
  let n = e.initial;
  n && (Helper_94_nr(t, `model`, n.model ? `manual` : `follow`), Helper_94_nr(t, `context`, n.context || `first`));
}

// ── VariableDeclaration · Nodes_125_oi, Nodes_125_si
export var Nodes_125_oi = GetCurrentNodeId_(),
  Nodes_125_si = `sessionDae.side-tabs.v1` + (Nodes_125_oi ? `:` + Nodes_125_oi : ``);

// ── VariableDeclaration · API_PREFIX_RE, Nodes_135_i, Nodes_135_vi
var API_PREFIX_RE = /^\/api\/(?:auth\/|node-list$)/,
  Nodes_135_i = function (e) {
    let t = e?.baseUrl,
      n = e?.on_unauthorized;
    return function (e, r) {
      let i = e;
      return t && typeof e == `string` && (i = new URL(e, t).toString()), fetch(i, r).then(e => {
        if (e.status === 401) try {
          n?.(e);
        } catch {}
        return e;
      });
    };
  }({
    on_unauthorized: function (e) {
      let t;
      try {
        t = e.clone();
      } catch {
        Helper_134_hi();
        return;
      }
      t.json().then(e => {
        Helper_133_mi(e) || Helper_134_hi();
      }, () => Helper_134_hi());
    }
  }),
  Nodes_135_vi;

// ── VariableDeclaration · ApiFetch
export function ApiFetch(e, t) {
  let n = e;
  if (typeof e == `string` && e.startsWith(`/api/`) && !API_PREFIX_RE.test(e)) {
    let t = GetPathNodeId_();
    t !== `` && (n = t + e);
  }
  let r = Nodes_135_vi,
    i = GetPathNodeId_();
  return !r || !i || typeof n != `string` || !n.startsWith(`${i}/api/`) ? Nodes_135_i(n, t) : Nodes_135_i(n, t).then(e => (e.status === 403 && e.headers?.get?.(`X-Node-Gate`) === `denied` && Nodes_135_vi === r && r(), e));
}

// ── VariableDeclaration · Nodes_137_bi
export var Nodes_137_bi = 8e3;

// ── FunctionDeclaration · Helper_151_ua
function Helper_151_ua(e) {
  let t = e();
  if (!t.standalone_mode || t.current_node_id !== null || Helper_150_la()) return;
  let n = null;
  try {
    let e = localStorage.getItem(Util_149_ca);
    if (e) {
      let t = JSON.parse(e);
      typeof t?.node_id == `string` && t.node_id.length > 0 && (n = t.node_id);
    }
  } catch {}
  let r = t.nodes.filter(e => !e.is_self);
  if (r.length === 0) return;
  if (n !== null) {
    let e = r.find(e => e.id === n);
    if (e) {
      Helper_84_mn(e.id);
      return;
    }
  }
  let i = r.find(e => Helper_146_ia(e) === `ready`) ?? r.find(e => Helper_146_ia(e) === `connecting`);
  Helper_84_mn(i ? i.id : r[0].id);
}

// ── FunctionDeclaration · Helper_152_da
function Helper_152_da(e, t) {
  let n = e().current_node_id;
  if (n === null || t.some(e => e.id === n)) return;
  let r = null;
  try {
    let e = localStorage.getItem(Util_149_ca);
    if (!e) return;
    let t = JSON.parse(e);
    typeof t?.node_id == `string` && t.node_id.length > 0 && (r = t.node_id);
  } catch {
    return;
  }
  if (r === n) try {
    localStorage.removeItem(Util_149_ca);
  } catch {}
}

// ── VariableDeclaration · ApiNodeList_fa, ApiNodeList_pa, useNodesStore
export var ApiNodeList_fa = 0,
  ApiNodeList_pa = null,
  useNodesStore = CreateStore_((e, t) => ({
    current_node_id: GetCurrentNodeId_(),
    nodes: [],
    loading: !1,
    error: null,
    standalone_mode: !1,
    portal_mode: !1,
    roster_push: !1,
    dek_pending: !1,
    node_legacy: !1,
    ApplyRosterUpdate: t => {
      if (!Array.isArray(t)) return !1;
      let n = [];
      for (let e of t) {
        let t = Helper_148_sa(e);
        if (!t) return !1;
        n.push(t);
      }
      return new Set(n.map(e => e.id)).size === n.length && (ApiNodeList_fa++, ApiNodeList_pa = null, e({
        nodes: n,
        error: null,
        loading: !1
      }), !0);
    },
    RefreshNodes: () => {
      if (ApiNodeList_pa) return ApiNodeList_pa;
      if (t().loading) return Promise.resolve();
      let n = ++ApiNodeList_fa,
        r = useAuthGateStore.getState().email;
      return e({
        loading: !0,
        error: null
      }), ApiNodeList_pa = (async () => {
        try {
          let i = await ApiFetch(`/api/node-list`, {
            method: `GET`,
            signal: AbortSignal.timeout(1e4)
          });
          if (!i.ok) throw Error(`HTTP ${i.status}`);
          let a = await i.json();
          if (n !== ApiNodeList_fa || r !== useAuthGateStore.getState().email) return;
          if (!Array.isArray(a?.nodes) || a.roster_state === `unknown` || a.roster_state === `stale`) throw Error(`节点列表暂不可用`);
          let o = [];
          for (let e of a.nodes) {
            let t = Helper_148_sa(e);
            if (!t) throw Error(`节点列表格式错误`);
            o.push(t);
          }
          if (new Set(o.map(e => e.id)).size !== o.length) throw Error(`重复的节点 ID`);
          let s = a.standalone === !0,
            c = a.portal_mode === !0;
          e({
            nodes: o,
            error: null,
            standalone_mode: s,
            portal_mode: c,
            roster_push: a.roster_push === !0
          }), c && a.roster_state !== `fresh` || Helper_152_da(t, o), Helper_151_ua(t);
        } catch (t) {
          n === ApiNodeList_fa && e({
            error: String(t)
          });
        } finally {
          n === ApiNodeList_fa && e({
            loading: !1
          }), ApiNodeList_pa = null;
        }
      })();
    },
    async VerifyNode(n, r) {
      let i = ++ApiNodeList_fa,
        a = useAuthGateStore.getState().email;
      e({
        loading: !0
      });
      try {
        let o = await ApiFetch(`/api/node-list`, {
          cache: `no-store`,
          headers: {
            "X-Node-Roster-Refresh": `1`
          },
          signal: r
        });
        if (o.status === 401 || o.status === 403) return `identity`;
        if (!o.ok) return `unknown`;
        let s = await o.json();
        if (r.aborted || i !== ApiNodeList_fa || t().current_node_id !== n) return `unknown`;
        if (a !== useAuthGateStore.getState().email || s?.rebind) return `identity`;
        if (!s?.roster_state) return `legacy`;
        if (s.roster_state !== `fresh` || s.portal_mode !== !0 || !Array.isArray(s.nodes)) return `unknown`;
        let c = [];
        for (let e of s.nodes) {
          let t = Helper_148_sa(e);
          if (!t || !t.id.trim()) return `unknown`;
          c.push(t);
        }
        return new Set(c.map(e => e.id)).size === c.length ? (e({
          nodes: c,
          portal_mode: !0,
          standalone_mode: !0,
          error: null
        }), c.some(e => e.id === n) ? `present` : (Helper_152_da(t, c), `absent`)) : `unknown`;
      } catch {
        return `unknown`;
      } finally {
        i === ApiNodeList_fa && e({
          loading: !1
        });
      }
    },
    RenameNode: async (n, r) => {
      let i = typeof r == `string` ? r.trim() : ``;
      if (i.length < Util_147_aa || i.length > Util_147_oa) return {
        ok: !1,
        message: `invalid_name`
      };
      let a = t().nodes.find(e => e.id === n),
        o = (a ? a.is_self : n === GetCurrentNodeId_()) ? `/api/node-rename` : `/node/${encodeURIComponent(n)}/api/node-rename`;
      try {
        let r = await ApiFetch(o, {
            method: `POST`,
            headers: {
              "Content-Type": `application/json`
            },
            body: JSON.stringify({
              name: i
            })
          }),
          a = await r.json();
        if (r.ok && a?.ok) {
          let r = typeof a.name == `string` ? a.name : i;
          return e({
            nodes: t().nodes.map(e => e.id === n ? {
              ...e,
              display_name: r
            } : e)
          }), {
            ok: !0
          };
        }
        return {
          ok: !1,
          message: a?.message ?? `rename_failed`
        };
      } catch {
        return {
          ok: !1,
          message: `rename_failed`
        };
      }
    }
  }));

// ── FunctionDeclaration · Helper_213_rc
function Helper_213_rc(e, t, n, r) {
  return n.length === 0 ? null : new Map(e.roster_).set(t, Helper_212_nc(e.roster_.get(t), n, r));
}

// ── VariableDeclaration · Nodes_214_B, Nodes_214_ic
export var Nodes_214_B = CreateStore_()(Helper_171_co((e, t) => ({
    events_: new Map(),
    agent_events_: new Map(),
    snapshot_pending_: new Map(),
    pending_live_: new Map(),
    trim_seq_: new Map(),
    history_floor_len_: new Map(),
    input_restore_seq_: new Map(),
    btw_state_: new Map(),
    command_window_: new Map(),
    command_closed_: new Map(),
    snapshot_ids_: new Map(),
    roster_: new Map(),
    todos_: new Map(),
    session_state_: new Map(),
    legacy_raw_: new Map(),
    agent_reconcile_: new Map(),
    shells_: new Map(),
    id_set_: new Map(),
    message_id_index_: new Map(),
    BeginSnapshot(t) {
      e(e => e.snapshot_pending_.get(t) ? e : {
        snapshot_pending_: new Map(e.snapshot_pending_).set(t, !0)
      });
    },
    AppendEvents(t, n) {
      for (let e of n) Helper_201_hs(t, e);
      e(e => {
        if (n.length === 0) return e;
        if (e.snapshot_pending_.get(t)) {
          let r = e.pending_live_.get(t) ?? [],
            i = [...r],
            a = 0,
            o = new Set(r.map(e => e.id));
          for (let e of n) o.has(e.id) || (o.add(e.id), i.push(e), i.length - a > 8e3 && (o.delete(i[a].id), a++));
          let s = a > 0 ? i.slice(a) : i;
          return {
            pending_live_: new Map(e.pending_live_).set(t, s)
          };
        }
        let r = Helper_208_Ts(e, t),
          i = new Map(e.message_id_index_.get(t) ?? []),
          a = !1,
          o = e.snapshot_ids_.get(t),
          s = e.events_.get(t) ?? Nodes_214_ic,
          c = s,
          l = e.trim_seq_,
          u = e.history_floor_len_.get(t) ?? 0,
          d = e.agent_events_.get(t),
          f = d == null ? new Map() : new Map(d),
          p = !1,
          m = e.todos_.get(t),
          h = m,
          g = [],
          _ = () => {
            r.clear();
            for (let e of c) r.add(e.id);
            for (let e of f.values()) for (let t of e) r.add(t.id);
            i.clear();
            for (let e = 0; e < c.length; e++) {
              let t = c[e];
              Helper_174_mo(t) && !i.has(t.message_id) && i.set(t.message_id, e);
            }
            a = !0;
          },
          v = 0;
        for (; v < n.length;) {
          let e = n[v];
          if (Helper_202_gs(e)) {
            h = Helper_196_us(h, e), v++;
            continue;
          }
          if (o?.has(e.id) || r.has(e.id)) {
            v++;
            continue;
          }
          if (e.agent_id != null) {
            let t = e.agent_id,
              i = f.get(t) ?? [];
            if (Helper_174_mo(e)) {
              let s = e.message_id,
                c = [e];
              for (v++; v < n.length;) {
                let e = n[v];
                if (Helper_202_gs(e) || o?.has(e.id) || r.has(e.id) || e.agent_id !== t || !Helper_174_mo(e) || e.message_id !== s) break;
                c.push(e), v++;
              }
              for (let e of c) g.push(e);
              let l = i.length,
                u = Helper_182_Co(i, c);
              if (u !== i) {
                let e = u.length > l,
                  n = e ? u[l].id : null,
                  i = Helper_206_Cs(u);
                f.set(t, i), p = !0, i === u ? e && n !== null && (r.add(n), a = !0) : _();
              }
              continue;
            }
            g.push(e);
            let s = [...i, e],
              c = Helper_206_Cs(s);
            f.set(t, c), p = !0, c === s ? (r.add(e.id), a = !0) : _(), v++;
            continue;
          }
          if (Helper_174_mo(e)) {
            let s = e.message_id,
              d = [e];
            for (v++; v < n.length;) {
              let e = n[v];
              if (Helper_202_gs(e) || o?.has(e.id) || r.has(e.id) || e.agent_id != null || !Helper_174_mo(e) || e.message_id !== s) break;
              d.push(e), v++;
            }
            let f = i.get(s) ?? -1,
              p = c.length,
              m = Helper_182_Co(c, d, f);
            if (m === c) continue;
            let h = m.length > p,
              y = h ? m[p].id : null,
              b = Helper_205_Ss(l, t, m, u),
              x = b.events !== m;
            c = b.events, l = b.trim_seq_, x ? _() : h && y !== null && (r.add(y), i.set(s, p), a = !0);
            for (let e of Helper_211_tc(d, f)) g.push(e);
            continue;
          }
          g.push(e);
          let s = [...c, e],
            d = Helper_205_Ss(l, t, s, u),
            m = d.events !== s;
          c = d.events, l = d.trim_seq_, m ? _() : (r.add(e.id), a = !0), v++;
        }
        let y = c === s ? e.events_ : new Map(e.events_).set(t, c),
          b = e.agent_events_;
        p && (b = new Map(e.agent_events_).set(t, f));
        let x = Helper_213_rc(e, t, g, `live`),
          S = a ? new Map(e.id_set_).set(t, r) : e.id_set_,
          C = a ? new Map(e.message_id_index_).set(t, i) : e.message_id_index_;
        return y === e.events_ && b === e.agent_events_ && x == null && (h == null || h === m) && !a ? e : {
          events_: y,
          trim_seq_: l,
          agent_events_: b,
          id_set_: S,
          message_id_index_: C,
          ...(x == null ? {} : {
            roster_: x
          }),
          ...(h != null && h !== m ? {
            todos_: new Map(e.todos_).set(t, h)
          } : {})
        };
      });
    },
    AppendEvent(e, n) {
      t().AppendEvents(e, [n]);
    },
    ApplySnapshotEvents(t, n) {
      let r = Helper_173_po(n);
      for (let e of r) Helper_201_hs(t, e);
      e(e => {
        let n = new Set(r.map(e => e.id)),
          i = new Set(),
          a = [],
          o = new Map(),
          s = [],
          c = e.todos_.get(t),
          l = c;
        for (let e of r) if (!i.has(e.id)) {
          if (i.add(e.id), s.push(e), Helper_202_gs(e)) l = Helper_196_us(l, e);else if (e.agent_id != null) {
            let t = o.get(e.agent_id) ?? [];
            t.push(e), o.set(e.agent_id, t);
          } else a.push(e);
        }
        let u = Helper_208_Ts(e, t),
          d = e.events_.get(t) ?? Nodes_214_ic,
          f = Helper_185_Eo(d, Helper_180_xo(a), u),
          p = Helper_210_ec(f),
          m = [],
          h = e.pending_live_.get(t);
        if (h) {
          for (let e of h) if (!n.has(e.id) && !i.has(e.id)) {
            if (i.add(e.id), Helper_202_gs(e)) l = Helper_196_us(l, e);else if (m.push(e), e.agent_id != null) {
              let t = o.get(e.agent_id) ?? [];
              t.push(e), o.set(e.agent_id, t);
            } else {
              let t = f.length,
                n = typeof e.message_id == `string` ? p.get(e.message_id) ?? -1 : -1;
              f = Helper_179_bo(f, e, n), n === -1 && Helper_174_mo(e) && f.length > t && p.set(e.message_id, t);
            }
          }
        }
        let g = Helper_205_Ss(e.trim_seq_, t, f, e.history_floor_len_.get(t) ?? 0),
          _ = g.events === d ? e.events_ : new Map(e.events_).set(t, g.events),
          v = e.agent_events_;
        if (o.size > 0) {
          let n = e.agent_events_.get(t),
            r = n == null,
            i = new Map(n ?? []);
          for (let [e, t] of o) {
            let a = n?.get(e) ?? Nodes_214_ic,
              o = Helper_206_Cs(Helper_185_Eo(a, Helper_180_xo(t), u));
            o !== a && (i.set(e, o), r = !0);
          }
          r && (v = new Map(e.agent_events_)).set(t, i);
        }
        let y = e.roster_.get(t),
          b = y;
        s.length > 0 && (b = Helper_212_nc(y, s, `snapshot`)), m.length > 0 && (b = Helper_212_nc(b, m, `replay`));
        let x = b != null && b !== y ? new Map(e.roster_).set(t, b) : null,
          S = new Map(e.pending_live_);
        S.delete(t);
        let C = new Map(e.snapshot_pending_);
        C.delete(t);
        let w = new Map(e.snapshot_ids_).set(t, n),
          T = g.events !== d || v !== e.agent_events_,
          E = e.id_set_,
          D = e.message_id_index_;
        if (T) {
          let n = v.get(t);
          E = new Map(e.id_set_).set(t, Helper_209_Es(g.events, n)), D = new Map(e.message_id_index_).set(t, Helper_210_ec(g.events));
        }
        return {
          events_: _,
          trim_seq_: g.trim_seq_,
          agent_events_: v,
          id_set_: E,
          message_id_index_: D,
          ...(x == null ? {} : {
            roster_: x
          }),
          pending_live_: S,
          snapshot_pending_: C,
          snapshot_ids_: w,
          ...(l != null && l !== c ? {
            todos_: new Map(e.todos_).set(t, l)
          } : {})
        };
      });
    },
    PrependHistoryEvents(t, n) {
      for (let e of n) Helper_201_hs(t, e);
      e(e => {
        let r = new Set(),
          i = [],
          a = new Map(),
          o = [],
          s = e.todos_.get(t),
          c = s;
        for (let s of n) if (Helper_202_gs(s)) c = Helper_196_us(c, s);else if (!r.has(s.id) && !Helper_207_ws(e, t, s.id)) {
          if (r.add(s.id), o.push(s), s.agent_id != null) {
            let e = a.get(s.agent_id) ?? [];
            e.push(s), a.set(s.agent_id, e);
          } else i.push(s);
        }
        if (o.length === 0 && (c == null || c === s)) return e;
        let l = Helper_213_rc(e, t, o, `prepend`),
          u = e.events_;
        if (i.length > 0) {
          let n = e.events_.get(t) ?? [];
          u = new Map(e.events_).set(t, Helper_181_So(n, i));
        }
        let d = e.agent_events_;
        if (a.size > 0) {
          let n = e.agent_events_.get(t) ?? new Map(),
            r = new Map(n);
          for (let [e, t] of a) {
            let i = n.get(e) ?? [];
            r.set(e, Helper_181_So(i, t));
          }
          d = new Map(e.agent_events_).set(t, r);
        }
        let f = u !== e.events_ || d !== e.agent_events_,
          p = e.id_set_,
          m = e.message_id_index_;
        if (f) {
          let n = d.get(t);
          p = new Map(e.id_set_).set(t, Helper_209_Es(u.get(t) ?? Nodes_214_ic, n)), m = new Map(e.message_id_index_).set(t, Helper_210_ec(u.get(t) ?? Nodes_214_ic));
        }
        let h = u.get(t) ?? Nodes_214_ic,
          g = new Map(e.history_floor_len_).set(t, Math.max(e.history_floor_len_.get(t) ?? 0, Math.min(h.length, Util_203_s)));
        return {
          events_: u,
          agent_events_: d,
          history_floor_len_: g,
          id_set_: p,
          message_id_index_: m,
          ...(l == null ? {} : {
            roster_: l
          }),
          ...(c != null && c !== s ? {
            todos_: new Map(e.todos_).set(t, c)
          } : {})
        };
      });
    },
    EndSnapshotPending(t) {
      e(e => {
        let n = e.pending_live_.get(t);
        if (!e.snapshot_pending_.get(t) && !n) return e;
        let r = e.events_,
          i = e.trim_seq_,
          a = e.agent_events_,
          o = e.id_set_,
          s = e.message_id_index_,
          c = e.todos_.get(t),
          l = c,
          u = [];
        if (n && n.length > 0) {
          let c = e.snapshot_ids_.get(t),
            d = new Map(),
            f = e.events_.get(t) ?? [],
            p = f,
            m = Helper_208_Ts(e, t),
            h = new Map(e.message_id_index_.get(t) ?? []),
            g = !1;
          for (let r of n) if (Helper_202_gs(r)) l = Helper_196_us(l, r);else if (!c?.has(r.id) && !m.has(r.id)) {
            if (u.push(r), r.agent_id != null) {
              let n = r.agent_id,
                i = d.get(n) ?? e.agent_events_.get(t)?.get(n) ?? [],
                a = i.length,
                o = Helper_179_bo(i, r);
              if (d.set(n, o), o === i) continue;
              o.length > a && (m.add(r.id), g = !0);
            } else {
              let e = p.length,
                t = typeof r.message_id == `string` ? h.get(r.message_id) ?? -1 : -1,
                n = Helper_179_bo(p, r, t);
              if (n === p) continue;
              let i = n.length > e;
              p = n, i && (m.add(r.id), Helper_174_mo(r) && h.set(r.message_id, e), g = !0);
            }
          }
          let _ = !1;
          if (p !== f) {
            let n = Helper_205_Ss(e.trim_seq_, t, p, e.history_floor_len_.get(t) ?? 0);
            r = new Map(e.events_).set(t, n.events), i = n.trim_seq_, _ = n.events !== p;
          }
          let v = !1;
          if (d.size > 0) {
            let n = e.agent_events_.get(t) ?? new Map(),
              r = new Map(n);
            for (let [e, t] of d) {
              let n = Helper_206_Cs(t);
              r.set(e, n), n !== t && (v = !0);
            }
            a = new Map(e.agent_events_).set(t, r);
          }
          if (_ || v) {
            let n = r.get(t) ?? Nodes_214_ic,
              i = a.get(t);
            o = new Map(e.id_set_).set(t, Helper_209_Es(n, i)), s = new Map(e.message_id_index_).set(t, Helper_210_ec(n));
          } else g && (o = new Map(e.id_set_).set(t, m), s = new Map(e.message_id_index_).set(t, h));
        }
        let d = Helper_213_rc(e, t, u, `replay`),
          f = new Map(e.pending_live_);
        f.delete(t);
        let p = new Map(e.snapshot_pending_);
        return p.delete(t), {
          events_: r,
          trim_seq_: i,
          agent_events_: a,
          id_set_: o,
          message_id_index_: s,
          ...(d == null ? {} : {
            roster_: d
          }),
          pending_live_: f,
          snapshot_pending_: p,
          ...(l != null && l !== c ? {
            todos_: new Map(e.todos_).set(t, l)
          } : {})
        };
      });
    },
    RemoveSession(t) {
      e(e => {
        if (!e.events_.has(t) && !e.agent_events_.has(t) && !e.snapshot_pending_.has(t) && !e.pending_live_.has(t) && !e.trim_seq_.has(t) && !e.history_floor_len_.has(t) && !e.input_restore_seq_.has(t) && !e.btw_state_.has(t) && !e.command_window_.has(t) && !e.command_closed_.has(t) && !e.snapshot_ids_.has(t) && !e.roster_.has(t) && !e.todos_.has(t) && !e.session_state_.has(t) && !e.legacy_raw_.has(t) && !e.agent_reconcile_.has(t) && !e.shells_.has(t) && !e.id_set_.has(t) && !e.message_id_index_.has(t)) return e;
        let n = new Map(e.events_);
        n.delete(t);
        let r = new Map(e.agent_events_);
        r.delete(t);
        let i = new Map(e.snapshot_pending_);
        i.delete(t);
        let a = new Map(e.pending_live_);
        a.delete(t);
        let o = new Map(e.trim_seq_);
        o.delete(t);
        let s = new Map(e.history_floor_len_);
        s.delete(t);
        let c = new Map(e.input_restore_seq_);
        c.delete(t);
        let l = new Map(e.btw_state_);
        l.delete(t);
        let u = new Map(e.command_window_);
        u.delete(t);
        let d = new Map(e.command_closed_);
        d.delete(t);
        let f = new Map(e.snapshot_ids_);
        f.delete(t);
        let p = new Map(e.roster_);
        p.delete(t);
        let m = new Map(e.todos_);
        m.delete(t);
        let h = new Map(e.session_state_);
        h.delete(t);
        let g = new Map(e.legacy_raw_);
        g.delete(t);
        let _ = new Map(e.agent_reconcile_);
        _.delete(t);
        let v = new Map(e.id_set_);
        v.delete(t);
        let y = new Map(e.message_id_index_);
        y.delete(t);
        let b = new Map(e.shells_);
        return b.delete(t), {
          events_: n,
          agent_events_: r,
          snapshot_pending_: i,
          pending_live_: a,
          trim_seq_: o,
          history_floor_len_: s,
          input_restore_seq_: c,
          btw_state_: l,
          command_window_: u,
          command_closed_: d,
          snapshot_ids_: f,
          roster_: p,
          todos_: m,
          session_state_: h,
          legacy_raw_: g,
          agent_reconcile_: _,
          shells_: b,
          id_set_: v,
          message_id_index_: y
        };
      });
    },
    ClearShellsState(t) {
      e(e => {
        if (!e.shells_.has(t)) return e;
        let n = new Map(e.shells_);
        return n.delete(t), {
          shells_: n
        };
      });
    },
    SetShellsState(t, n) {
      e(e => ({
        shells_: new Map(e.shells_).set(t, {
          shells: Array.isArray(n.shells) ? n.shells : [],
          shell_control: n.shell_control === !0,
          stale: n.stale === !0
        })
      }));
    },
    ApplySessionState(t, n) {
      e(e => {
        let r = new Map(e.agent_reconcile_);
        return r.delete(t), {
          session_state_: new Map(e.session_state_).set(t, n),
          agent_reconcile_: r
        };
      });
    },
    ApplyAgentReconcile(t, n) {
      e(e => {
        let r = new Map(e.agent_reconcile_.get(t) ?? new Map());
        for (let e of n) r.set(e.agent_id, e);
        return {
          agent_reconcile_: new Map(e.agent_reconcile_).set(t, r)
        };
      });
    },
    ClearSessionState(t) {
      e(e => {
        if (!e.session_state_.has(t)) return e;
        let n = new Map(e.session_state_);
        return n.delete(t), {
          session_state_: n
        };
      });
    },
    SetLegacyRaw(t) {
      e(e => ({
        legacy_raw_: new Map(e.legacy_raw_).set(t, !0)
      }));
    },
    ClearLegacyRaw(t) {
      e(e => {
        if (!e.legacy_raw_.has(t)) return e;
        let n = new Map(e.legacy_raw_);
        return n.delete(t), {
          legacy_raw_: n
        };
      });
    },
    BumpInputRestoreSeq_(t) {
      e(e => {
        let n = e.input_restore_seq_.get(t) ?? 0;
        return {
          input_restore_seq_: new Map(e.input_restore_seq_).set(t, n + 1)
        };
      });
    },
    ApplyBtwEvent_(t, n) {
      e(e => {
        if (n.phase === `start`) {
          let r = new Map(e.btw_state_);
          return r.set(t, {
            phase: `start`,
            btw_id: n.btw_id,
            question: n.question
          }), {
            btw_state_: r
          };
        }
        let r = e.btw_state_.get(t) ?? null;
        if (r == null || r.btw_id !== n.btw_id) return e;
        if (n.phase === `answer`) {
          let i = new Map(e.btw_state_);
          return i.set(t, {
            ...r,
            phase: `answer`,
            answer: n.answer
          }), {
            btw_state_: i
          };
        }
        let i = new Map(e.btw_state_);
        return i.set(t, null), {
          btw_state_: i
        };
      });
    },
    ClearBtwState_(t) {
      e(e => {
        if (e.btw_state_.get(t) == null) return e;
        let n = new Map(e.btw_state_);
        return n.set(t, null), {
          btw_state_: n
        };
      });
    },
    ApplyCommandWindowEvent_(t, n) {
      e(e => {
        let r = e.command_closed_.get(t);
        return r !== void 0 && r.includes(n) || e.command_window_.get(t) === n ? e : {
          command_window_: new Map(e.command_window_).set(t, n)
        };
      });
    },
    OpenCommandWindow_(t, n) {
      e(e => {
        let r = e.command_closed_.get(t) ?? Util_203_bs,
          i = r.includes(n);
        return !i && e.command_window_.get(t) === n ? e : {
          command_window_: new Map(e.command_window_).set(t, n),
          ...(i ? {
            command_closed_: new Map(e.command_closed_).set(t, r.filter(e => e !== n))
          } : {})
        };
      });
    },
    CloseCommandWindow_(t, n) {
      e(e => {
        if (e.command_window_.get(t) !== n) return e;
        let r = [...(e.command_closed_.get(t) ?? Util_203_bs).filter(e => e !== n), n];
        return {
          command_window_: new Map(e.command_window_).set(t, null),
          command_closed_: new Map(e.command_closed_).set(t, r.length > 32 ? r.slice(r.length - 32) : r)
        };
      });
    }
  }))),
  Nodes_214_ic = [];

// ── FunctionDeclaration · Helper_243_dl
export async function Helper_243_dl(e) {
  let t = await e.json().catch(() => null);
  if (!e.ok) return {
    login: {
      state: `error`,
      error: t && typeof t == `object` && `error` in t ? String(t.error) : `HTTP ${e.status}`
    },
    federation_enabled: !1
  };
  let n = !!(t && typeof t == `object` && `federation_enabled` in t && t.federation_enabled);
  return {
    login: Helper_238_al(t),
    federation_enabled: n
  };
}

// ── VariableDeclaration · RefreshNode
export var RefreshNode = `节点的回答格式不对（不是预期的 JSON），请刷新页面或重启服务后再试`;

// ── FunctionDeclaration · Helper_408_h1
export async function Helper_408_h1(e, t) {
  if (t.sha256) return t.sha256;
  let n = await ApiFetch(`/api/attachments/file?` + new URLSearchParams({
    session_id: e,
    id: t.id
  }), {
    cache: `no-store`
  });
  if (n.ok && n.body) return Helper_405_f1(n.body);
}

// ── FunctionDeclaration · GetRemoteNodeContext_
export function GetRemoteNodeContext_() {
  return function () {
    try {
      return GetPathNodeId_();
    } catch {
      return ``;
    }
  }() === `` ? {
    remote: !1,
    machine_id: null
  } : {
    remote: !0,
    machine_id: function () {
      try {
        return GetCurrentNodeId_();
      } catch {
        return null;
      }
    }()
  };
}

// ── FunctionDeclaration · BuildWsUrl_
export function BuildWsUrl_(e, t = typeof window < `u` ? window.location.href : `http://localhost:3000/`, n) {
  if (e.mode === `remote`) {
    let t = new URL(`/ws`, e.baseUrl);
    return t.protocol === `https:` ? t.protocol = `wss:` : t.protocol === `http:` && (t.protocol = `ws:`), t.searchParams.set(`canon_token`, e.ticket), t.toString();
  }
  let r = new URL(t),
    i = r.protocol === `https:` ? `wss:` : `ws:`,
    a = n === void 0 ? Helper_78_on(r.pathname) ?? `` : n;
  return `${i}//${r.host}${a}/ws`;
}

// ── FunctionDeclaration · InterruptNode_
export function InterruptNode_(e) {
  return e ? e.browser_webai.state === `up` ? e.webai_relay.state === `connecting` && e.webai_relay.reason === `relay_handoff` ? `正在切换中继` : e.webai_relay.state === `up` ? e.relay_node.state === `down` ? e.relay_node.reason === `node_unreachable` ? `节点响应超时` : `节点离线` : e.relay_node.state === `connecting` ? `正在连接节点` : null : `中继连接中断` : `正在重新连接` : null;
}

// ── FunctionDeclaration · Helper_482_m2
export function Helper_482_m2() {
  let e = useNodesStore.getState().current_node_id ?? null;
  e !== Connection_480_d2 && (Set_Connection_480_d2(e), useConnectionStore.getState().ReturnPendingInputsToDrafts());
}

// ── FunctionDeclaration · Helper_484_h2
export function Helper_484_h2() {
  return useNodesStore.getState().current_node_id != null;
}

// ── FunctionDeclaration · Helper_503_u4
export function Helper_503_u4(e = useNodesStore.getState().current_node_id) {
  return `sessionDae.folders.` + JSON.stringify([location.pathname, e]);
}

// ── FunctionDeclaration · Helper_533_h3
export function Helper_533_h3(e) {
  if (!e || typeof e != `object`) return null;
  let t = e.mode;
  return t !== void 0 && typeof t != `string` ? null : t === `portal` ? `portal` : `standalone`;
}

// ── FunctionDeclaration · Helper_534_g3
export function Helper_534_g3() {
  return Util_535_v3 ? `portal` : Util_535_3 ? `standalone` : `unknown`;
}

// ── FunctionDeclaration · SidebarList
export function SidebarList() {
  let e = useNodesStore(e => e.current_node_id),
    t = useNodesStore(e => e.nodes),
    n = useNodesStore(e => e.error),
    r = useNodesStore(e => e.loading),
    i = useNodesStore(e => e.standalone_mode),
    a = useNodesStore(e => e.portal_mode),
    o = useNodesStore(e => e.RefreshNodes),
    s = useNodesStore(e => e.RenameNode),
    c = useAuthStore(e => e.login),
    l = c.state === `logged-in` && c.user_email ? c.user_email : `已登录`,
    [d, f] = React.useState(!1),
    [m, h] = React.useState(null),
    [g, _] = React.useState(null),
    [y, b] = React.useState({}),
    x = React.useRef(null),
    S = React.useRef(null),
    C = React.useRef(null),
    w = React.useId();
  React.useEffect(() => {
    o();
  }, []), React.useEffect(() => {
    d && o();
  }, [d]), React.useEffect(() => {
    if (!d) return;
    let e = () => {
      let e = Helper_672_v9(x.current);
      e && b(Helper_673_y9(e));
    };
    e();
    function t(e) {
      let t = e.target;
      x.current?.contains(t) || S.current?.contains(t) || f(!1);
    }
    function n(e) {
      e.key === `Escape` && (f(!1), x.current?.focus());
    }
    window.addEventListener(`resize`, e), document.addEventListener(`pointerdown`, t), document.addEventListener(`keydown`, n);
    let r = S.current?.querySelector(`[data-node-row][data-current="true"]`),
      i = S.current?.querySelector(`[data-node-row]`);
    return (r ?? i)?.focus(), () => {
      window.removeEventListener(`resize`, e), document.removeEventListener(`pointerdown`, t), document.removeEventListener(`keydown`, n), N();
    };
  }, [d]), React.useEffect(() => {
    if (g === null) return;
    let e = setTimeout(() => _(null), 3e3);
    return () => clearTimeout(e);
  }, [g]);
  let T = e === null,
    E = T ? t.find(e => e.is_self) : t.find(t => t.id === e),
    D = !E || E.online,
    O = T ? a ? `选择节点…` : `本机` : E?.display_name ?? Helper_671_9(e),
    k = T ? null : e,
    A = i ? t.filter(e => !e.is_self).length : t.length,
    j = (typeof y.width == `number` ? y.width : 280) < 260;
  function M(t) {
    return T ? t.is_self : t.id === e;
  }
  function N() {
    C.current !== null && (window.clearTimeout(C.current), C.current = null);
  }
  function P(e, t) {
    if (M(e)) {
      if (t === 0) {
        f(!1);
        return;
      }
      N(), C.current = window.setTimeout(() => {
        C.current = null, f(!1);
      }, OverlayRgb_g9);
    } else Helper_84_mn(e.is_self ? null : e.id);
  }
  async function ee(e, t) {
    let n = t.trim();
    if (n.length === 0 || n.length > OverlayRgb_f9) {
      _(`无效名称`);
      return;
    }
    let r = await s(e, n);
    r.ok ? (h(null), _(null)) : _(r.message ?? `rename_failed`);
  }
  function F() {
    h(null), _(null);
  }
  let te = D ? DESIGN_TOKENS.success : DESIGN_TOKENS.ink_muted_48;
  return jsxRuntime.jsxs(`div`, {
    style: PrimaryRgb_x9.container,
    children: [a && jsxRuntime.jsxs(`div`, {
      style: PrimaryRgb_x9.portal_header,
      children: [jsxRuntime.jsx(`span`, {
        style: PrimaryRgb_x9.portal_user,
        children: l
      }), jsxRuntime.jsx(`button`, {
        type: `button`,
        style: PrimaryRgb_x9.portal_logout_btn,
        className: `sessionDae-btn`,
        onClick: () => void useAuthStore.getState().Logout(),
        children: `登出`
      })]
    }), jsxRuntime.jsxs(`button`, {
      ref: x,
      type: `button`,
      className: `sessionDae-btn`,
      style: {
        ...PrimaryRgb_x9.trigger,
        ...(d ? PrimaryRgb_x9.trigger_open : {})
      },
      onClick: function () {
        if (d) {
          f(!1);
          return;
        }
        let e = Helper_672_v9(x.current);
        e && b(Helper_673_y9(e)), f(!0);
      },
      title: `切换节点`,
      "aria-haspopup": `dialog`,
      "aria-expanded": d,
      "aria-controls": w,
      children: [jsxRuntime.jsx(`span`, {
        style: {
          ...PrimaryRgb_x9.dot,
          background: te
        }
      }), jsxRuntime.jsxs(`span`, {
        style: PrimaryRgb_x9.trigger_label,
        children: [jsxRuntime.jsx(`span`, {
          style: PrimaryRgb_x9.trigger_main,
          children: T && E?.display_name ? E.display_name : O
        }), T && E?.display_name ? jsxRuntime.jsx(`span`, {
          style: PrimaryRgb_x9.trigger_secondary,
          children: `（本机）`
        }) : null, !T && k ? jsxRuntime.jsxs(`span`, {
          style: PrimaryRgb_x9.trigger_secondary,
          children: [` · `, k]
        }) : null]
      }), jsxRuntime.jsx(`span`, {
        style: {
          ...PrimaryRgb_x9.chevron,
          transform: d ? `rotate(180deg)` : `rotate(0deg)`
        },
        children: jsxRuntime.jsx(WithNameView, {
          name: `down`,
          size: 14
        })
      })]
    }), d && jsxRuntime.jsxs(`div`, {
      ref: S,
      id: w,
      role: `dialog`,
      "aria-label": `切换节点`,
      className: `sessionDae-node-panel`,
      style: {
        ...PrimaryRgb_x9.panel,
        ...y
      },
      onKeyDown: function (e) {
        if (m !== null || e.key !== `ArrowDown` && e.key !== `ArrowUp` && e.key !== `Home` && e.key !== `End`) return;
        let t = Array.from(S.current?.querySelectorAll(`[data-node-row]`) ?? []);
        if (t.length === 0) return;
        let n = t.indexOf(document.activeElement),
          r = null;
        e.key === `ArrowDown` ? r = (n + 1) % t.length : e.key === `ArrowUp` ? r = (n - 1 + t.length) % t.length : e.key === `Home` ? r = 0 : e.key === `End` && (r = t.length - 1), r !== null && (e.preventDefault(), t[r].focus());
      },
      children: [jsxRuntime.jsxs(`div`, {
        style: PrimaryRgb_x9.panel_head,
        children: [jsxRuntime.jsxs(`span`, {
          style: PrimaryRgb_x9.panel_title,
          children: [`节点 `, jsxRuntime.jsx(`span`, {
            style: PrimaryRgb_x9.count,
            children: A
          })]
        }), jsxRuntime.jsx(`button`, {
          type: `button`,
          className: `sessionDae-btn sessionDae-btn--icon`,
          style: PrimaryRgb_x9.refresh_btn,
          "aria-label": `刷新节点列表`,
          title: `刷新节点列表`,
          disabled: r,
          onClick: () => void o(),
          children: jsxRuntime.jsx(Icon, {
            name: `refresh`,
            size: 13,
            className: r ? `sessionDae-spin` : void 0
          })
        })]
      }), jsxRuntime.jsxs(`div`, {
        style: PrimaryRgb_x9.node_list,
        className: `sessionDae-sidebar-list`,
        children: [n ? jsxRuntime.jsx(`div`, {
          style: PrimaryRgb_x9.error_row,
          children: `节点列表不可用`
        }) : null, !n && i && t.length === 0 ? jsxRuntime.jsxs(`div`, {
          style: PrimaryRgb_x9.empty_state,
          children: [jsxRuntime.jsx(`div`, {
            style: PrimaryRgb_x9.empty_state_msg,
            children: `账号下没有可访问的节点`
          }), jsxRuntime.jsx(`button`, {
            type: `button`,
            style: PrimaryRgb_x9.empty_state_refresh_btn,
            className: `sessionDae-btn`,
            onClick: () => void o(),
            children: `刷新节点列表`
          }), jsxRuntime.jsx(`div`, {
            style: PrimaryRgb_x9.empty_state_hint,
            children: `新节点注册后约 5 分钟(rewrap 周期)可正常解密内容`
          })]
        }) : null, !n && !i && t.length === 0 && T ? jsxRuntime.jsxs(`div`, {
          style: PrimaryRgb_x9.placeholder_self_row,
          children: [jsxRuntime.jsx(`span`, {
            style: {
              ...PrimaryRgb_x9.dot,
              background: DESIGN_TOKENS.success
            }
          }), jsxRuntime.jsx(`span`, {
            style: PrimaryRgb_x9.row_name,
            children: `本机`
          })]
        }) : null, t.map(e => {
          if (i && e.is_self || e.state === `registering`) return null;
          let t = Helper_146_ia(e) === `connecting`,
            n = M(e),
            r = m === e.id;
          return jsxRuntime.jsxs(`div`, {
            children: [jsxRuntime.jsx(`div`, {
              className: `sessionDae-node-row`,
              "data-current": n ? `true` : void 0,
              children: r ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
                children: [jsxRuntime.jsx(`span`, {
                  style: {
                    ...PrimaryRgb_x9.dot,
                    background: e.online ? DESIGN_TOKENS.success : DESIGN_TOKENS.ink_muted_48,
                    marginLeft: 8
                  }
                }), jsxRuntime.jsx(`input`, {
                  style: PrimaryRgb_x9.input,
                  defaultValue: e.display_name ?? ``,
                  maxLength: OverlayRgb_f9,
                  autoFocus: !0,
                  onClick: e => e.stopPropagation(),
                  onMouseDown: e => e.stopPropagation(),
                  onDoubleClick: e => e.stopPropagation(),
                  onKeyDown: t => {
                    if (t.key === `Enter`) {
                      t.preventDefault();
                      let n = t.target;
                      ee(e.id, n.value);
                    } else t.key === `Escape` && (t.preventDefault(), t.stopPropagation(), F());
                  },
                  onBlur: F
                })]
              }) : jsxRuntime.jsxs(jsxRuntime.Fragment, {
                children: [jsxRuntime.jsxs(`button`, {
                  type: `button`,
                  className: `sessionDae-node-row__main`,
                  "data-node-row": !0,
                  "data-current": n ? `true` : void 0,
                  "aria-current": n ? `true` : void 0,
                  onClick: t => P(e, t.detail),
                  onDoubleClick: () => function (e) {
                    M(e) && (N(), h(e.id), _(null));
                  }(e),
                  children: [jsxRuntime.jsx(`span`, {
                    style: {
                      ...PrimaryRgb_x9.dot,
                      background: e.online ? DESIGN_TOKENS.success : DESIGN_TOKENS.ink_muted_48
                    }
                  }), jsxRuntime.jsx(`span`, {
                    style: PrimaryRgb_x9.row_name,
                    children: e.display_name ?? Helper_671_9(e.id)
                  }), j ? null : jsxRuntime.jsx(`span`, {
                    style: PrimaryRgb_x9.row_id,
                    title: e.id,
                    children: e.id
                  }), t ? jsxRuntime.jsx(`span`, {
                    style: PrimaryRgb_x9.row_offline_tag,
                    children: `连接中`
                  }) : null, !e.online && !t ? jsxRuntime.jsx(`span`, {
                    style: PrimaryRgb_x9.row_offline_tag,
                    children: `离线`
                  }) : null, n ? jsxRuntime.jsx(`span`, {
                    style: PrimaryRgb_x9.row_check,
                    children: jsxRuntime.jsx(Icon, {
                      name: `check`,
                      size: 13
                    })
                  }) : null]
                }), n ? jsxRuntime.jsx(`button`, {
                  type: `button`,
                  className: `sessionDae-node-edit`,
                  "aria-label": `重命名节点`,
                  title: `重命名节点`,
                  onClick: t => {
                    t.stopPropagation(), h(e.id), _(null);
                  },
                  children: jsxRuntime.jsx(Icon, {
                    name: `edit`,
                    size: 13
                  })
                }) : null]
              })
            }), r && g ? jsxRuntime.jsx(`div`, {
              style: PrimaryRgb_x9.row_error_line,
              children: g
            }) : null]
          }, e.id);
        })]
      }), jsxRuntime.jsx(`div`, {
        style: PrimaryRgb_x9.panel_hint,
        children: j ? `↑↓ · Enter · Esc` : `↑↓ 选择 · Enter 切换 · Esc 关闭`
      })]
    })]
  });
}

// ── 跨模块可变绑定的 setter（ESM 导出是实时绑定：其它模块通过 setter 赋值，读取导入的绑定即可看到新值）。
export function Set_Nodes_135_vi(value) { Nodes_135_vi = value; return value; }
