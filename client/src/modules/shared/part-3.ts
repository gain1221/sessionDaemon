// sessionDae/client/src/modules/shared/part-3.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：shared — 通用工具：排序/搜索/路径/格式化/剪贴板等纯函数与小组件。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as ReactDOM from "react-dom";
import { Helper_188_ns, Helper_368_ug, RandomUuid_ } from "./part-1.ts";
import { DESIGN_TOKENS } from "./tokens.ts";
import { Helper_604_ox } from "./part-2.ts";

// ── FunctionDeclaration · Helper_684_pS
export function Helper_684_pS(e) {
  try {
    let t = JSON.parse(localStorage.getItem(e) || `[]`);
    return Array.isArray(t) ? t.filter(e => typeof e == `string`) : [];
  } catch {
    return [];
  }
}

// ── FunctionDeclaration · Helper_685_mS
export function Helper_685_mS(e, t) {
  try {
    localStorage.setItem(e, JSON.stringify(t));
  } catch {}
}

// ── VariableDeclaration · Util_688_S
export var Util_688_S = 6;

// ── VariableDeclaration · PrimaryRgb
export var PrimaryRgb = {
  banner: {
    display: `flex`,
    alignItems: `center`,
    gap: 10,
    padding: `6px 14px`,
    fontSize: 13,
    flexShrink: 0,
    borderBottom: `1px solid`
  },
  downloading: {
    background: `rgba(var(--sessionDae-primary-rgb), 0.10)`,
    borderColor: `rgba(var(--sessionDae-primary-rgb), 0.35)`,
    color: DESIGN_TOKENS.primary
  },
  available: {
    background: `rgba(var(--sessionDae-warning-rgb), 0.10)`,
    borderColor: `rgba(var(--sessionDae-warning-rgb), 0.35)`,
    color: DESIGN_TOKENS.warning
  },
  installing: {
    background: `rgba(var(--sessionDae-error-rgb), 0.10)`,
    borderColor: `rgba(var(--sessionDae-error-rgb), 0.30)`,
    color: DESIGN_TOKENS.error
  },
  applied: {
    background: `rgba(var(--sessionDae-success-rgb), 0.10)`,
    borderColor: `rgba(var(--sessionDae-success-rgb), 0.35)`,
    color: DESIGN_TOKENS.success
  },
  label: {
    fontWeight: 500
  },
  reject_hint: {
    fontSize: 11,
    opacity: .75,
    fontStyle: `italic`
  },
  spacer: {
    flex: 1
  },
  btn_primary: {
    padding: `4px 12px`,
    background: DESIGN_TOKENS.primary,
    border: `none`,
    borderRadius: 9999,
    color: DESIGN_TOKENS.on_primary,
    fontSize: 12,
    cursor: `pointer`
  },
  btn_danger: {
    padding: `4px 12px`,
    background: DESIGN_TOKENS.error,
    border: `none`,
    borderRadius: 9999,
    color: DESIGN_TOKENS.on_primary,
    fontSize: 12,
    cursor: `pointer`
  },
  btn_secondary: {
    padding: `4px 12px`,
    background: `transparent`,
    border: `1px solid ${DESIGN_TOKENS.hairline}`,
    borderRadius: 9999,
    color: DESIGN_TOKENS.ink,
    fontSize: 12,
    cursor: `pointer`
  },
  modal_backdrop: {
    position: `fixed`,
    inset: 0,
    background: `rgba(var(--sessionDae-overlay-rgb), 0.45)`,
    display: `flex`,
    alignItems: `center`,
    justifyContent: `center`,
    zIndex: 9999
  },
  modal_box: {
    background: DESIGN_TOKENS.surface_pearl,
    color: DESIGN_TOKENS.ink,
    borderRadius: 8,
    padding: `18px 22px`,
    maxWidth: 420,
    boxShadow: `0 6px 24px rgba(var(--sessionDae-overlay-rgb), 0.18)`
  },
  modal_title: {
    fontSize: 15,
    fontWeight: 600,
    marginBottom: 8
  },
  modal_body: {
    fontSize: 13,
    lineHeight: 1.5,
    marginBottom: 16
  },
  modal_actions: {
    display: `flex`,
    gap: 10,
    justifyContent: `flex-end`
  }
};

// ── VariableDeclaration · Util_703_oC
var Util_703_oC = new WeakMap();

// ── FunctionDeclaration · Helper_704_sC
export function Helper_704_sC(e, t, n) {
  let r = e.history,
    i = Symbol();
  if (Util_703_oC.set(e, i), !r.state?.sessionDaeFilePreview) {
    let e = {
      ...r.state,
      sessionDaeSideThread: t
    };
    r.state?.sessionDaeSideThread ? r.replaceState(e, ``) : r.pushState(e, ``);
  }
  let a = e => {
    e.state?.sessionDaeFilePreview || (e.state?.sessionDaeSideThread ? e.state.sessionDaeSideThread !== t && r.replaceState({
      ...e.state,
      sessionDaeSideThread: t
    }, ``) : n());
  };
  return e.addEventListener(`popstate`, a), () => {
    e.removeEventListener(`popstate`, a);
    let n = () => {
      Util_703_oC.get(e) === i && (Util_703_oC.delete(e), r.state?.sessionDaeSideThread === t && !r.state?.sessionDaeFilePreview && r.back());
    };
    r.state?.sessionDaeFilePreview ? e.addEventListener(`popstate`, n, {
      once: !0
    }) : queueMicrotask(n);
  };
}

// ── FunctionDeclaration · Helper_705_cC
export function Helper_705_cC(e, t) {
  let n = e.history,
    r = RandomUuid_(),
    i = () => n.state?.sessionDaeFilePreview === r,
    a = {
      ...n.state,
      sessionDaeFilePreview: r
    };
  n.state?.sessionDaeFilePreview ? n.replaceState(a, ``) : n.pushState(a, ``);
  let o = !1,
    s = () => {
      i() || (o = !0, t());
    };
  return e.addEventListener(`popstate`, s), {
    close() {
      o || (o = !0, i() ? n.back() : t());
    },
    dispose() {
      e.removeEventListener(`popstate`, s), queueMicrotask(() => {
        !o && i() && (o = !0, n.back());
      });
    }
  };
}

// ── VariableDeclaration · Util_706_lC, Util_706_uC
export var Util_706_lC = ReactDOM,
  Util_706_uC = 131072;

// ── FunctionDeclaration · Helper_708_fC
export function Helper_708_fC(e, t) {
  return `/api/attachments/file?` + new URLSearchParams({
    session_id: e,
    id: t
  }).toString();
}

// ── FunctionDeclaration · Helper_710_mC
export function Helper_710_mC(e, t) {
  let n = new Map(t.filter(e => !e.relpath).map(e => [e.filename, e])),
    r = [];
  for (let t of e.matchAll(/#([^\s#]+)/g)) {
    let e = n.get(t[1]);
    e && (r.push(e), n.delete(t[1]));
  }
  return r;
}

// ── FunctionDeclaration · Helper_711_hC
export function Helper_711_hC(e) {
  return e < 1024 ? e + ` B` : e < 1048576 ? Math.ceil(e / 1024) + ` KB` : (e / 1048576).toFixed(1) + ` MB`;
}

// ── FunctionDeclaration · Helper_712_gC
export function Helper_712_gC(e, t, n = new Map()) {
  let r = new Map(t.filter(e => !e.relpath).map(e => [e.filename, n.get(e.filename) ?? e.filename])),
    i = new Set(),
    a = e.replace(/#([^\s#]+) ?/g, (e, t) => {
      let n = r.get(t);
      return n ? (i.add(`#` + n), ``) : e;
    }),
    o = i.size ? [...i].join(` `) + ` ` : ``;
  return {
    body: a,
    prefix: o,
    message: o && a.startsWith(`/`) ? a + ` ` + o.trimEnd() : o + a
  };
}

// ── FunctionDeclaration · Helper_713_C
export function Helper_713_C(e) {
  let t = new Map(),
    n = new Map();
  for (let r of e) {
    if (r.relpath || !r.sha256) continue;
    let e = JSON.stringify([r.content_type, r.size, r.sha256]),
      i = t.get(e);
    i && i !== r.filename ? n.set(r.filename, i) : t.set(e, r.filename);
  }
  return n;
}

// ── FunctionDeclaration · Helper_723_Z
export function Helper_723_Z(e, t) {
  try {
    return Helper_368_ug(e, t);
  } catch {
    throw Error(`ScrimFrom_: expected a #rrggbb token hex or var(--token), got ${e}`);
  }
}

// ── FunctionDeclaration · Helper_736_gw
export function Helper_736_gw(e, t) {
  let n = new Map(),
    r = new Map(),
    i,
    a;
  for (let t = e.length - 1; t >= 0; t--) {
    let n = e[t];
    n.kind === `user` && (i = a = void 0), (n.kind === `tool` || n.kind === `tool_group`) && i && !a && (a = i), n.kind === `assistant` && !n.isStreaming && n.text && (i = n.key), i && (n.kind === `tool` || n.kind === `assistant`) && r.set(n.key, n.kind === `tool` ? a ?? i : i);
  }
  for (let e of t) {
    let t = r.get(e.toolKey ?? ``) ?? r.get(e.messageId ?? ``) ?? r.get(`rec:` + e.messageId);
    if (!t) continue;
    let i = n.get(t) ?? [];
    i.push(e), n.set(t, i);
  }
  return n;
}

// ── FunctionDeclaration · WithSize_
export function WithSize_({
  size: e
}) {
  return e < 1024 ? e + ` B` : e < 1048576 ? (e / 1024).toFixed(1) + ` KB` : (e / 1048576).toFixed(1) + ` MB`;
}

// ── VariableDeclaration · Util_751_lT, Util_751_uT, Util_751_dT
export var Util_751_lT = .5,
  Util_751_uT = .75,
  Util_751_dT = 999500;

// ── FunctionDeclaration · Helper_752_fT
export function Helper_752_fT(e) {
  if (!Number.isFinite(e) || e <= 0) return `0`;
  let t = Math.round(e);
  return t >= Util_751_dT ? `${Helper_755_hT(t / 1e6)}M` : t >= 1e3 ? `${Helper_755_hT(t / 1e3)}k` : String(t);
}

// ── FunctionDeclaration · Helper_754_mT
export function Helper_754_mT(e) {
  return typeof e != `number` || !Number.isFinite(e) || e <= 0 ? 0 : Math.round(e);
}

// ── FunctionDeclaration · Helper_755_hT
function Helper_755_hT(e) {
  let t = Math.round(e * 10) / 10;
  return t >= 10 || Number.isInteger(t) ? t.toFixed(0) : t.toFixed(1);
}

// ── FunctionDeclaration · Helper_756_gT
export function Helper_756_gT(e) {
  return e == null || e.stale === !0 ? !1 : e.breaker_tripped ? !0 : e.mode === `collapse` && e.collapse_errors > 0;
}

// ── VariableDeclaration · Util_757_T
var Util_757_T = 80;

// ── FunctionDeclaration · Helper_758_vT
function Helper_758_vT(e) {
  let t = e.collapse_last_error_kind,
    n = e.collapse_last_error,
    r = typeof t == `string` && t.length > 0,
    i = typeof n == `string` && n.length > 0;
  if (!r && !i) return ``;
  let a = [];
  return r && a.push(t), i && a.push(n.length > Util_757_T ? `${n.slice(0, Util_757_T)}…` : n), ` · last: ${a.join(`: `)}`;
}

// ── FunctionDeclaration · Error_
export function Error_(e) {
  if (e == null) return null;
  if (e.stale === !0) return `Collapse 健康态已过期（无新的压缩事件，按未知处理）`;
  if (e.breaker_tripped) return `Collapse breaker tripped → autocompact resumed（${e.empty_spawns} 次空跑 / ${e.collapse_errors} 次错误）${Helper_758_vT(e)}`;
  if (e.mode !== `collapse`) return e.mode === `reactive` ? `Reactive compact（413 兜底）` : `Autocompact 接管（collapse 已交出）`;
  let t = [`${e.staged_spans} staged`];
  return e.collapse_errors > 0 && t.push(`${e.collapse_errors} errors`), e.empty_spawns > 0 && t.push(`${e.empty_spawns} empty runs`), `Collapse: ${t.join(` · `)}${Helper_758_vT(e)}`;
}

// ── FunctionDeclaration · Helper_760_bT
export function Helper_760_bT(e, t) {
  return t === `` || e.some(e => e.id === t) ? e : [{
    id: t
  }, ...e];
}

// ── FunctionDeclaration · Helper_761_xT
export function Helper_761_xT(e, t) {
  let n = e.find(e => e.id === t),
    r = n ? n.id : t,
    i = n && typeof n.context_length == `number` && Number.isFinite(n.context_length) && n.context_length > 0 ? Helper_752_fT(n.context_length) : null;
  return {
    label: r,
    context_label: i,
    tooltip: i ? `${r} · ${i}` : r
  };
}

// ── VariableDeclaration · Util_762_ST
var Util_762_ST = [`deepseek-v4-pro`, `deepseek-v4.1-flash`, `deepseek-v4.1-flash-1214`, `glm-5.2`, `glm-5.3`, `glm-5.4`, `MiniMax-M3.1-Flash`];

// ── FunctionDeclaration · Helper_763_CT
export function Helper_763_CT(e, t) {
  let n = new Map(e.map(({
      id: e
    }) => [e.toLowerCase(), e])),
    r = [...t, ...Util_762_ST].map(e => n.get(e.toLowerCase())).filter(e => !!e);
  return [...new Set(r)].slice(0, Util_762_ST.length);
}

// ── FunctionDeclaration · Helper_764_wT
export function Helper_764_wT(e) {
  let t = e.match(/^(?:claude-)?(sonnet|opus|haiku)-(\d+)(?:-(\d+))?$/i);
  return t ? t[1][0].toUpperCase() + t[1].slice(1) + ` ` + t[2] + (t[3] ? `.` + t[3] : ``) : e.replace(/^deepseek-v(\d+(?:\.\d+)?)-flash(?:-\d+)?$/i, `DeepSeek V$1 Flash`);
}

// ── VariableDeclaration · Util_767_eE, Util_767_tE
export var Util_767_eE = Object.freeze({
    images: 0,
    accepted: 0,
    first_name: null
  }),
  Util_767_tE = 8e3;

// ── FunctionDeclaration · Helper_768_nE
export function Helper_768_nE(e, t) {
  return {
    model_id: e,
    image_count: t.images,
    accepted_count: t.accepted,
    first_name: t.first_name
  };
}

// ── FunctionDeclaration · Helper_769_rE
export function Helper_769_rE(e, t, n) {
  return t === `accepted` ? {
    ...e,
    accepted: e.accepted + 1
  } : {
    images: e.images + 1,
    accepted: e.accepted,
    first_name: e.first_name ?? (typeof n == `string` && n !== `` ? n : null)
  };
}

// ── FunctionDeclaration · Helper_770_iE
export function Helper_770_iE(e, t) {
  let n = Number.isFinite(t?.images) && t.images > 0 ? Math.floor(t.images) : 0;
  if (n === 0) return e;
  let r = typeof t?.first_name == `string` && t.first_name !== `` ? t.first_name : null;
  return {
    images: e.images + n,
    accepted: e.accepted,
    first_name: e.first_name ?? r
  };
}

// ── FunctionDeclaration · Helper_771_aE
export function Helper_771_aE(e) {
  return Number.isFinite(e) && e > 0 ? Math.floor(e) : 1;
}

// ── FunctionDeclaration · Helper_773_sE
export function Helper_773_sE(e, t, n) {
  return e ? e(n) : t?.current ?? void 0;
}

// ── FunctionDeclaration · Helper_774_cE
export function Helper_774_cE(e, t, n) {
  let r = null;
  return {
    get current() {
      return e.current;
    },
    set current(i) {
      if (e.current = i, i == null) {
        r !== null && (t.current.delete(r), r = null);
        return;
      }
      let a = n.current;
      r !== null && r !== a && t.current.delete(r), t.current.set(a, i), r = a;
    }
  };
}

// ── VariableDeclaration · Util_775_lE, Util_775_uE
var Util_775_lE = [`local-command-stdout`, `local-command-stderr`, `bash-stdout`, `bash-stderr`, `task-notification`, `tick`],
  Util_775_uE = `teammate-message`;

// ── FunctionDeclaration · Helper_776_dE
export function Helper_776_dE(e) {
  if (!e || typeof e != `object` || e.type !== `user_message`) return !1;
  let t = e.content;
  if (!t || typeof t != `object`) return !1;
  let n = t.text;
  if (typeof n != `string` || n.trim().length === 0) return !1;
  let r = n.trim();
  return !(Util_775_lE.some(e => r.indexOf(`<${e}>`) !== -1) || r.indexOf(`<${Util_775_uE}`) !== -1);
}

// ── VariableDeclaration · Util_777_fE
export var Util_777_fE = `open-tail`;

// ── FunctionDeclaration · Helper_778_pE
export function Helper_778_pE(e, t) {
  return typeof t == `string` && t.length > 0 ? t : `no-id-${e}`;
}

// ── FunctionDeclaration · Helper_782_E
export function Helper_782_E(e, t) {
  if (e.length === 0 || t.length <= e.length) return !1;
  for (let n = 0; n < e.length; n++) if (t[n] !== e[n]) return !1;
  return !0;
}

// ── FunctionDeclaration · Helper_786_xE
export function Helper_786_xE(e) {
  let t = [],
    n = 0;
  for (let r = 0; r < e.length; r += 1) e[r] === `
` && (t.push(e.slice(n, r + 1)), n = r + 1);
  return n < e.length && t.push(e.slice(n)), t;
}

// ── FunctionDeclaration · Helper_788_CE
export function Helper_788_CE(e) {
  let t = 0,
    n = e.indexOf("```");
  for (; n !== -1;) t++, n = e.indexOf("```", n + 3);
  return t;
}

// ── FunctionDeclaration · Helper_789_wE
export function Helper_789_wE(e) {
  let t = new Map(),
    n = new Map(),
    r = new Map();
  for (let i of e) if (i.type === `queue_state`) {
    let e = i.content;
    if (!e || typeof e != `object` || typeof e.op != `string` || !Array.isArray(e.items)) continue;
    switch (e.op) {
      case `boot`:
        t.clear(), n.clear(), r.clear();
        break;
      case `enqueue`:
        t.clear();
        for (let r of e.items) n.has(r.id) || t.set(r.id, {
          id: r.id,
          text: r.text,
          mode: r.mode
        });
        break;
      case `dequeue`:
        {
          let a = i.id;
          for (let i of e.drained ?? []) {
            let e = t.get(i.id);
            e != null && (t.delete(i.id), n.set(i.id, e), r.set(i.id, a));
          }
          break;
        }
      case `pop`:
      case `remove`:
        for (let i of e.popped ?? []) t.delete(i.id), n.delete(i.id), r.delete(i.id);
        for (let i of e.removed ?? []) t.delete(i.id), n.delete(i.id), r.delete(i.id);
        break;
      case `clear`:
        t.clear();
        break;
      case `consumed`:
        for (let i of e.consumed ?? []) t.delete(i), n.delete(i), r.delete(i);
        break;
      case `sync`:
        {
          let i = new Set();
          t.clear();
          for (let r of e.items) typeof r?.id == `string` && (i.add(r.id), n.has(r.id) || t.set(r.id, {
            id: r.id,
            text: r.text,
            mode: r.mode
          }));
          for (let e of [...n.keys()]) i.has(e) || (n.delete(e), r.delete(e));
        }
    }
  } else if (i.type === `user_message`) {
    let e = i.content;
    if (!e || typeof e != `object`) continue;
    let a = e.input_id;
    if (typeof a != `string`) continue;
    if (t.has(a)) {
      t.delete(a);
      continue;
    }
    if (n.has(a)) {
      let e = r.get(a);
      if (n.delete(a), r.delete(a), e !== void 0) for (let [t, i] of r) i === e && (n.delete(t), r.delete(t));
    }
  }
  return {
    pending: [...t.values()],
    flushing: [...n.values()]
  };
}

// ── VariableDeclaration · Util_790_TE, Util_790_EE, Util_790_eD, Util_790_tD
var Util_790_TE = /^❯ \/(\S+)(?: ([^\n]*))?\n([\s\S]*)$/,
  Util_790_EE = /[─-╿]/,
  Util_790_eD = /(\S) {2,}(?=\S)/g,
  Util_790_tD = new Set([`.`, `?`, `!`]);

// ── FunctionDeclaration · Helper_791_nD
function Helper_791_nD(e) {
  for (let t of e.matchAll(Util_790_eD)) if (!Util_790_tD.has(t[1])) return !0;
  return !1;
}

// ── FunctionDeclaration · Helper_792_rD
export function Helper_792_rD(e) {
  let t = Util_790_TE.exec(e);
  if (t === null) return null;
  let n = t[3] ?? ``;
  return n.trim() === `` ? null : {
    args: t[2] ?? ``,
    body: n
  };
}

// ── FunctionDeclaration · Helper_793_iD
export function Helper_793_iD(e, t) {
  if (e === `jsx`) return `fixed`;
  let n = t.split(`
`);
  if (n.some(e => Util_790_EE.test(e))) return `fixed`;
  let r = 0;
  for (let e of n) if (Helper_791_nD(e) && (r += 1) >= 2) return `fixed`;
  return `flow`;
}

// ── FunctionDeclaration · Helper_794_aD
export function Helper_794_aD(e) {
  return e === `` ? 0 : e.split(`
`).length;
}

// ── VariableDeclaration · Util_795_oD, Util_795_sD, Util_795_cD, Util_795_lD, Util_795_uD, Util_795_dD, Util_795_fD, Util_795_pD
export var Util_795_oD = 64,
  Util_795_sD = 2e3,
  Util_795_cD = 2e3,
  Util_795_lD = 2e3,
  Util_795_uD = 16,
  Util_795_dD = 500,
  Util_795_fD = 4e5,
  Util_795_pD = 4e4;

// ── FunctionDeclaration · Helper_796_mD
export function Helper_796_mD(e) {
  return typeof e == `object` && !!e && !Array.isArray(e);
}

// ── FunctionDeclaration · Helper_797_hD
export function Helper_797_hD(e, t) {
  return e === void 0 || Helper_798_gD(e, t);
}

// ── FunctionDeclaration · Helper_798_gD
function Helper_798_gD(e, t) {
  return typeof e != `string` || e.length > Util_795_pD ? !1 : (t.chars += e.length, t.chars <= Util_795_fD);
}

// ── FunctionDeclaration · Helper_799_D
export function Helper_799_D(e) {
  return e === void 0 || typeof e == `boolean`;
}

// ── FunctionDeclaration · Helper_800_vD
function Helper_800_vD(e) {
  return e === void 0 || typeof e == `number` && Number.isFinite(e);
}

// ── FunctionDeclaration · Helper_801_yD
export function Helper_801_yD(e, t) {
  return !Array.isArray(e) || e.length > t ? null : e;
}

// ── FunctionDeclaration · Helper_802_bD
function Helper_802_bD(e, t) {
  return !(!Helper_796_mD(e) || !Helper_798_gD(e.label, t) || !Helper_798_gD(e.value, t) || !Helper_797_hD(e.tone, t) || !Helper_799_D(e.mono));
}

// ── FunctionDeclaration · Helper_803_xD
function Helper_803_xD(e, t) {
  return !(!Helper_796_mD(e) || !Helper_798_gD(e.text, t) || !Helper_797_hD(e.tone, t) || !Helper_799_D(e.mono));
}

// ── FunctionDeclaration · Helper_804_SD
function Helper_804_SD(e, t) {
  if (!Helper_796_mD(e)) return !1;
  let n = Helper_801_yD(e.columns, Util_795_uD);
  if (n === null) return !1;
  for (let e of n) if (!Helper_796_mD(e) || !Helper_798_gD(e.label, t) || e.align !== void 0 && e.align !== `left` && e.align !== `right` || !Helper_799_D(e.mono)) return !1;
  let r = Helper_801_yD(e.rows, Util_795_lD);
  if (r === null) return !1;
  for (let e of r) {
    if (!Helper_796_mD(e)) return !1;
    let n = Helper_801_yD(e.cells, Util_795_uD);
    if (n === null) return !1;
    for (let e of n) if (!Helper_803_xD(e, t)) return !1;
  }
  return !0;
}

// ── FunctionDeclaration · Helper_805_CD
function Helper_805_CD(e, t) {
  return !(!Helper_796_mD(e) || !Helper_798_gD(e.title, t) || !Helper_797_hD(e.subtitle, t) || !Helper_797_hD(e.meta, t) || !Helper_797_hD(e.tone, t) || !Helper_799_D(e.mono));
}

// ── FunctionDeclaration · Helper_806_wD
function Helper_806_wD(e, t) {
  if (!Helper_796_mD(e) || !Helper_797_hD(e.title, t) || !Helper_797_hD(e.note, t) || !Helper_799_D(e.collapsed)) return !1;
  if (e.rows !== void 0) {
    let n = Helper_801_yD(e.rows, Util_795_sD);
    if (n === null) return !1;
    for (let e of n) if (!Helper_802_bD(e, t)) return !1;
  }
  if (e.items !== void 0) {
    let n = Helper_801_yD(e.items, Util_795_cD);
    if (n === null) return !1;
    for (let e of n) if (!Helper_805_CD(e, t)) return !1;
  }
  return !(e.table !== void 0 && !Helper_804_SD(e.table, t));
}

// ── FunctionDeclaration · Helper_807_TD
export function Helper_807_TD(e, t) {
  let n = Helper_801_yD(e, Util_795_oD);
  if (n === null) return !1;
  for (let e of n) if (!Helper_806_wD(e, t)) return !1;
  return !0;
}

// ── FunctionDeclaration · Helper_808_ED
export function Helper_808_ED(e, t) {
  return !(!Helper_796_mD(e) || !Helper_798_gD(e.label, t) || typeof e.value != `number` || !Number.isFinite(e.value) || typeof e.max != `number` || !Number.isFinite(e.max) || !Helper_797_hD(e.caption, t) || !Helper_797_hD(e.tone, t));
}

// ── FunctionDeclaration · Helper_809_eO
export function Helper_809_eO(e, t) {
  return !(!Helper_796_mD(e) || !Helper_798_gD(e.path, t) || !Helper_797_hD(e.status, t) || !Helper_797_hD(e.patch, t) || !Helper_797_hD(e.note, t) || !Helper_800_vD(e.added) || !Helper_800_vD(e.removed));
}

// ── VariableDeclaration · Util_811_nO, Util_811_rO
export var Util_811_nO = `[truncated: event exceeded MAX_EVENT_BYTES]`,
  Util_811_rO = 3e5;

// ── FunctionDeclaration · Helper_813_aO
export function Helper_813_aO(e) {
  return typeof e == `string` ? e.startsWith(`<tool_use_error>`) || e.includes(`<error>`) : !1;
}

// ── FunctionDeclaration · Helper_814_oO
export function Helper_814_oO(e) {
  let t;
  for (let n of e.values()) n.call.content?.tool_name === `Bash` && n.state !== `running` && (t === void 0 || n.resultIndex > t.resultIndex) && (t = n);
  t !== void 0 && (t.isLatestBash = !0);
}

// ── VariableDeclaration · Util_815_sO, Util_815_cO, Util_815_lO, Util_815_uO, Util_815_dO
var Util_815_sO = {
    foldable: !1,
    isSearch: !1,
    isRead: !1,
    isList: !1,
    isRepl: !1
  },
  Util_815_cO = new Set([`find`, `grep`, `rg`, `ag`, `ack`, `locate`, `which`, `whereis`]),
  Util_815_lO = new Set([`cat`, `head`, `tail`, `less`, `more`, `wc`, `stat`, `file`, `strings`, `jq`, `awk`, `cut`, `sort`, `uniq`, `tr`]),
  Util_815_uO = new Set([`ls`, `tree`, `du`]),
  Util_815_dO = new Set([`echo`, `printf`, `true`, `false`, `:`]);

// ── FunctionDeclaration · Helper_816_fO
function Helper_816_fO(e) {
  let t = {
      isSearch: !1,
      isRead: !1,
      isList: !1
    },
    n = e.split(/(>>|>&|&&|\|\||[>|;\n])/).filter(e => e !== ``);
  if (n.length === 0) return t;
  let r = !1,
    i = !1,
    a = !1,
    o = !1,
    s = !1;
  for (let e of n) {
    if (s) {
      s = !1;
      continue;
    }
    if (e === `>` || e === `>>` || e === `>&`) {
      s = !0;
      continue;
    }
    if (e === `||` || e === `&&` || e === `|` || e === `;` || e === `
`) continue;
    let n = e.trim().split(/\s+/)[0];
    if (!n || Util_815_dO.has(n)) continue;
    o = !0;
    let c = Util_815_cO.has(n),
      l = Util_815_lO.has(n),
      u = Util_815_uO.has(n);
    if (!c && !l && !u) return t;
    c && (r = !0), l && (i = !0), u && (a = !0);
  }
  return o ? {
    isSearch: r,
    isRead: i,
    isList: a
  } : t;
}

// ── FunctionDeclaration · Helper_817_pO
export function Helper_817_pO(e, t) {
  if (e === `REPL`) return {
    foldable: !0,
    isSearch: !1,
    isRead: !1,
    isList: !1,
    isRepl: !0
  };
  if (e === `Read`) return {
    foldable: !0,
    isSearch: !1,
    isRead: !0,
    isList: !1,
    isRepl: !1
  };
  if (e === `Grep` || e === `Glob`) return {
    foldable: !0,
    isSearch: !0,
    isRead: !1,
    isList: !1,
    isRepl: !1
  };
  if (e === `Bash`) {
    let e = t;
    if (typeof e?.command == `string`) {
      let t = Helper_816_fO(e.command);
      if (t.isSearch || t.isRead || t.isList) return {
        foldable: !0,
        isRepl: !1,
        ...t
      };
    }
    return Util_815_sO;
  }
  return Util_815_sO;
}

// ── VariableDeclaration · Util_818_mO
var Util_818_mO = 300;

// ── FunctionDeclaration · Helper_819_hO
function Helper_819_hO(e) {
  let t = `$ ` + e.split(`
`).map(e => e.replace(/\s+/g, ` `).trim()).filter(e => e !== ``).join(`
`);
  return t.length > Util_818_mO ? t.slice(0, 299) + `…` : t;
}

// ── FunctionDeclaration · Helper_820_gO
function Helper_820_gO(e, t, n, r) {
  let i = [];
  if (e > 0 && i.push(((e, t, n) => e ? t : n)(r, `Searching for`, `Searched for`) + ` ` + e + ` ` + (e === 1 ? `pattern` : `patterns`)), t > 0) {
    let e = i.length === 0,
      n = r ? e ? `Reading` : `reading` : e ? `Read` : `read`;
    i.push(n + ` ` + t + ` ` + (t === 1 ? `file` : `files`));
  }
  if (n > 0) {
    let e = i.length === 0,
      t = r ? e ? `Listing` : `listing` : e ? `Listed` : `listed`;
    i.push(t + ` ` + n + ` ` + (n === 1 ? `directory` : `directories`));
  }
  let a = i.join(`, `);
  return r ? a + `…` : a;
}

// ── VariableDeclaration · Util_821_O, Util_821_vO
var Util_821_O = [`local-command-stdout`, `local-command-stderr`, `bash-stdout`, `bash-stderr`, `task-notification`, `tick`],
  Util_821_vO = `teammate-message`;

// ── FunctionDeclaration · Helper_822_yO
export function Helper_822_yO(e) {
  if (e.type !== `user_message`) return !1;
  let t = e.content?.text;
  if (typeof t != `string` || t.trim().length === 0) return !1;
  let n = t.trim();
  return !(Util_821_O.some(e => n.indexOf(`<${e}>`) !== -1) || n.indexOf(`<${Util_821_vO}`) !== -1);
}

// ── FunctionDeclaration · Helper_823_bO
export function Helper_823_bO(e) {
  return e.metadata?.truncated === !0;
}

// ── FunctionDeclaration · Helper_824_xO
export function Helper_824_xO(e, t, n) {
  return {
    anchor: e,
    keyId: t,
    time: n,
    searchCount: 0,
    listCount: 0,
    readFilePaths: new Set(),
    readOperationCount: 0,
    hint: void 0,
    truncated: !1,
    active: !1
  };
}

// ── FunctionDeclaration · Helper_825_SO
export function Helper_825_SO(e, t) {
  let n = t.fold;
  if (n.isRepl || typeof t.call.content?.tool_use_id != `string`) return;
  let r = t.call.content?.tool_args;
  n.isSearch ? (e.searchCount += 1, typeof r?.pattern == `string` && r.pattern !== `` && (e.hint = `"${r.pattern}"`)) : n.isList ? (e.listCount += 1, typeof r?.command == `string` && (e.hint = Helper_819_hO(r.command))) : n.isRead && (typeof r?.file_path == `string` && r.file_path !== `` ? (e.readFilePaths.add(r.file_path), e.hint = r.file_path) : (e.readOperationCount += 1, typeof r?.command == `string` && (e.hint = Helper_819_hO(r.command)))), e.truncated = e.truncated || Helper_823_bO(t.call), t.result !== void 0 && (e.truncated = e.truncated || Helper_823_bO(t.result)), t.state === `running` && (e.active = !0);
}

// ── FunctionDeclaration · Helper_826_CO
export function Helper_826_CO(e, t) {
  if (e === null) return;
  let n = e.readFilePaths.size > 0 ? e.readFilePaths.size : e.readOperationCount;
  (e.searchCount !== 0 || n !== 0 || e.listCount !== 0) && t.push({
    anchor: e.anchor,
    item: {
      kind: `tool_group`,
      key: `toolgroup:${e.keyId}`,
      searchCount: e.searchCount,
      readCount: n,
      listCount: e.listCount,
      countText: Helper_820_gO(e.searchCount, n, e.listCount, e.active),
      isActive: e.active,
      hint: e.hint,
      truncated: e.truncated,
      time: e.time
    }
  });
}

// ── FunctionDeclaration · Helper_829_EO
export function Helper_829_EO(e) {
  let t = new Set();
  for (let n of e) (n.type === `task_started` || n.type === `task_end`) && n.agent_id != null && n.content?.task_id === n.agent_id && t.add(n.content.task_id);
  return t;
}

// ── FunctionDeclaration · Helper_831_tk
export function Helper_831_tk(e) {
  let t = new Map();
  for (let n of e) {
    if (n.type !== `task_started`) continue;
    let e = n.content?.task_id,
      r = n.content?.description;
    typeof e == `string` && e !== `` && typeof r == `string` && r !== `` && (t.has(e) || t.set(e, r));
  }
  return t;
}

// ── FunctionDeclaration · Helper_832_nk
export function Helper_832_nk(e) {
  if (e.type !== `system`) return !1;
  let t = e.metadata?.compact;
  return t != null && (t.phase === `start` || t.phase === `end`);
}

// ── FunctionDeclaration · Helper_833_rk
export function Helper_833_rk(e) {
  return e.type === `system` ? e.metadata?.input_restore != null || e.metadata?.message_removed != null || e.metadata?.run_control != null : !1;
}

// ── FunctionDeclaration · Helper_834_ik
export function Helper_834_ik(e) {
  return e.type === `system` && e.metadata?.btw != null;
}

// ── FunctionDeclaration · Helper_836_ok
export function Helper_836_ok(e) {
  let t = [],
    n = null;
  for (let r = 0; r < e.length; r++) {
    let i = e[r];
    if (i.type !== `system`) continue;
    let a = i.metadata?.compact;
    if (a != null && (a.phase === `start` || a.phase === `end`)) {
      if (a.phase === `start`) n !== null && t.push({
        anchor: n.index,
        item: {
          kind: `compact`,
          key: n.id,
          state: `unmatched`,
          time: n.time,
          ...(n.trigger === void 0 ? {} : {
            trigger: n.trigger
          })
        }
      }), n = {
        id: i.id,
        index: r,
        time: i.time,
        ...(typeof a.trigger == `string` ? {
          trigger: a.trigger
        } : {})
      };else if (n !== null) {
        let e = a.ok,
          o = n.trigger ?? (typeof a.trigger == `string` ? a.trigger : void 0);
        t.push({
          anchor: r,
          item: {
            kind: `compact`,
            key: n.id,
            state: `settled`,
            ...(e === void 0 ? {} : {
              ok: e
            }),
            ...(e === !0 && a.preTokens !== void 0 ? {
              preTokens: a.preTokens
            } : {}),
            ...(e === !0 && a.postTokens !== void 0 ? {
              postTokens: a.postTokens
            } : {}),
            time: i.time,
            ...(o === void 0 ? {} : {
              trigger: o
            })
          }
        }), n = null;
      } else t.push({
        anchor: r,
        item: {
          kind: `compact`,
          key: i.id,
          state: `settled`,
          ok: a.ok ?? !0,
          time: i.time,
          ...(typeof a.trigger == `string` ? {
            trigger: a.trigger
          } : {})
        }
      });
    }
  }
  return {
    rows: t,
    live_start_ms: n === null ? null : n.time,
    last_unmatched_start: n === null ? null : {
      id: n.id,
      start_ms: n.time,
      ...(n.trigger === void 0 ? {} : {
        trigger: n.trigger
      })
    }
  };
}

// ── FunctionDeclaration · Helper_837_sk
export function Helper_837_sk(e, t, n) {
  if (n === void 0) return !1;
  let r = Helper_836_ok(e);
  return !(r.live_start_ms === null || !t || n - r.live_start_ms >= 3e5);
}

// ── FunctionDeclaration · Helper_838_ck
export function Helper_838_ck(e, t) {
  for (let n = e.length - 1; n >= 0; --n) {
    let r = e[n];
    if (r?.type !== `system`) continue;
    let i = r.metadata?.contextHealth;
    if (i != null && (i.mode === `collapse` || i.mode === `autocompact` || i.mode === `reactive`) && typeof i.breaker_tripped == `boolean` && Number.isFinite(i.effective_window) && i.effective_window > 0) return t === void 0 ? i : {
      ...i,
      stale: t - r.time >= Util_811_rO
    };
  }
  return null;
}

// ── FunctionDeclaration · Input_4
export function Input_4(e, t) {
  let n = e.content?.token_usage,
    r = (e.last_activity ?? e.time) - t,
    i = [];
  return r >= 100 && i.push((r / 1e3).toFixed(1) + ` 秒`), typeof n?.input_tokens == `number` && i.push(`输入 ` + n.input_tokens + ` tokens`), typeof n?.output_tokens == `number` && i.push(`输出 ` + n.output_tokens + ` tokens`), i.join(` · `);
}

// ── VariableDeclaration · Util_841_dk, Util_841_fk
export var Util_841_dk = [],
  Util_841_fk = 1e3;

// ── VariableDeclaration · OverlayRgb_mk, OverlayRgb_hk
export var OverlayRgb_mk = {
    container: {
      display: `flex`,
      alignItems: `center`,
      gap: 8,
      cursor: `pointer`,
      height: 26,
      padding: `0 8px`,
      borderRadius: 7
    },
    bar_bg: {
      width: 80,
      height: 6,
      background: DESIGN_TOKENS.surface_chip,
      borderRadius: 3,
      overflow: `hidden`
    },
    bar_fill: {
      height: `100%`,
      borderRadius: 3,
      transition: `width 0.3s ease`
    },
    label: {
      fontSize: 11,
      fontFamily: `'SF Mono', ui-monospace, monospace`,
      whiteSpace: `nowrap`
    },
    detail_popup: {
      position: `absolute`,
      top: `100%`,
      right: 0,
      marginTop: 4,
      background: DESIGN_TOKENS.surface_pearl,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 10,
      padding: 12,
      minWidth: 200,
      zIndex: 50,
      display: `flex`,
      flexDirection: `column`,
      gap: 8,
      boxShadow: `0 8px 24px rgba(var(--sessionDae-overlay-rgb), 0.45)`
    },
    detail_row: {
      display: `flex`,
      justifyContent: `space-between`,
      fontSize: 12
    },
    compact_btn: {
      marginTop: 4,
      padding: `6px 0`,
      background: DESIGN_TOKENS.warning,
      border: `none`,
      borderRadius: 8,
      color: DESIGN_TOKENS.on_primary,
      fontSize: 12,
      fontWeight: 500,
      cursor: `pointer`
    }
  },
  OverlayRgb_hk = {
    pending: DESIGN_TOKENS.ink_muted_48,
    in_progress: DESIGN_TOKENS.primary,
    completed: DESIGN_TOKENS.success,
    failed: DESIGN_TOKENS.error,
    stale: DESIGN_TOKENS.warning
  };

// ── FunctionDeclaration · Helper_847_yk
export function Helper_847_yk(e) {
  let t = new Date(e),
    n = new Date();
  return t.toDateString() === n.toDateString() ? t.toLocaleTimeString() : t.toLocaleDateString();
}

// ── FunctionDeclaration · Helper_855_nA
export function Helper_855_nA(e, t) {
  return e?.find(e => e.filename === t);
}

// ── FunctionDeclaration · Helper_869_bA
export function Helper_869_bA(e, t, n, r) {
  e === `/` && (t = 0, n = 1);
  let i = t && !/\s/.test(e[t - 1]) ? ` ` : ``,
    a = (n < e.length ? !/\s/.test(e[n]) : r.startsWith(`/`)) ? ` ` : ``;
  return {
    start: t,
    end: n,
    insert: i + r + a
  };
}

// ── VariableDeclaration · Util_870_xA, Util_870_SA
export var Util_870_xA = `sessionDae.html.shortcuts`,
  Util_870_SA = `sessionDae-shortcuts-changed`;

// ── FunctionDeclaration · Helper_871_CA
export function Helper_871_CA() {
  try {
    return localStorage.getItem(`sessionDae.stats`) !== `hide`;
  } catch {
    return !0;
  }
}

// ── FunctionDeclaration · Helper_872_wA
export function Helper_872_wA() {
  try {
    let e = JSON.parse(localStorage.getItem(Util_870_xA) || `null`);
    if (Array.isArray(e?.items)) {
      let t = e.items.filter(e => typeof e == `string` && e.trim());
      return {
        items: [...new Set(t)],
        autoHide: e.autoHide === !0,
        bindings: Array.isArray(e.bindings) ? e.bindings.filter(e => Array.isArray(e) && e.length === 2 && e.every(e => typeof e == `string`)) : []
      };
    }
  } catch {}
  return null;
}

// ── FunctionDeclaration · Helper_875_ej
export function Helper_875_ej(e) {
  return e === void 0 || e.sleeping || e.phase !== `armed` ? !1 : e.has_more;
}

// ── FunctionDeclaration · Helper_876_tj
export function Helper_876_tj(e, t) {
  return t > 0 && e <= t * 2;
}

// ── VariableDeclaration · ModelImage_nj, ModelImage_rj
export var ModelImage_nj = `当前模型不支持图片。要发图请先在顶部切换到多模态模型。`,
  ModelImage_rj = `文本输入`;

// ── FunctionDeclaration · Context_
export function Context_(e) {
  let t = typeof e?.model_id == `string` ? e.model_id : ``;
  if (t === ``) return {
    visible: !1,
    model_id: ``,
    context_label: null,
    show_text_only_badge: !1,
    hint: null
  };
  let n = e?.context_length,
    r = typeof n == `number` && Number.isFinite(n) && n > 0 ? `${Helper_752_fT(n)} 上下文` : null,
    i = e?.capability === `no`;
  return {
    visible: !0,
    model_id: t,
    context_label: r,
    show_text_only_badge: i,
    hint: i ? ModelImage_nj : null
  };
}

// ── FunctionDeclaration · Helper_883_lj（实现见 ./scroll-follow.ts，叶子模块便于单测）
export { Helper_883_lj } from "./scroll-follow.ts";

// ── VariableDeclaration · Util_884_uj
export var Util_884_uj = [];

// ── FunctionDeclaration · Helper_885_dj
export function Helper_885_dj(e, t) {
  let n = t.scanned > 0 && t.scanned <= e.length && e[t.scanned - 1] === t.boundary,
    r = n ? t.scanned : 0,
    i = n ? t.commands : Util_884_uj;
  for (let n = e.length - 1; n >= r; n--) {
    t.examined++;
    let r = e[n].content?.params?.web_ui_caps?.commands;
    if (Array.isArray(r)) {
      i = r.filter(e => typeof e?.name == `string`);
      break;
    }
  }
  return t.scanned = e.length, t.boundary = e.length > 0 ? e[e.length - 1] : null, t.commands = i, i;
}

// ── VariableDeclaration · Util_886_fj
var Util_886_fj = new WeakMap();

// ── FunctionDeclaration · Helper_887_pj
export function Helper_887_pj(e) {
  let t = Util_886_fj.get(e);
  if (t !== void 0) return t;
  let n = new Map();
  for (let t of e) t.kind === `system` && (n.has(t.key) || n.set(t.key, t));
  return Util_886_fj.set(e, n), n;
}

// ── FunctionDeclaration · Helper_888_mj
export function Helper_888_mj(e, t) {
  let n = new Set();
  for (let t of e) n.add(t.agent_id);
  if (t === void 0) return n;
  for (let e of t.values()) for (let t of e) {
    if (t.type !== `task_started` && t.type !== `task_end`) continue;
    let e = t.content?.task_id;
    e != null && n.add(e);
  }
  return n;
}

// ── FunctionDeclaration · Helper_889_hj
export function Helper_889_hj(e, t) {
  let n = e?.get(t);
  if (n == null) return null;
  let r = null;
  for (let e of n) (e.type === `task_started` || e.type === `task_end`) && Helper_188_ns(e) && (r === null || e.time > r) && (r = e.time);
  return r;
}

// ── FunctionDeclaration · Helper_891_j
export function Helper_891_j(e, t) {
  return e > 0 ? `Agents · ${e}/${t} 运行中` : t > 0 ? `Agents · ${t} 个` : `Agents`;
}

// ── VariableDeclaration · Util_892_vj
export var Util_892_vj = 3e4;

// ── FunctionDeclaration · Helper_893_yj
export function Helper_893_yj(e, t) {
  let n = [];
  for (let r of e) if (r.status === `running` && !(t - r.last_time < 3e5) && (n.push(r.agent_id), n.length >= 256)) break;
  return n;
}

// ── FunctionDeclaration · Helper_894_bj
export function Helper_894_bj(e) {
  let t = [];
  for (let n of e) if (n.status === `running` && (t.push(n.agent_id), t.length >= 256)) break;
  return t;
}

// ── FunctionDeclaration · Helper_895_xj
export function Helper_895_xj(e) {
  let t = new Map();
  for (let n of e) t.set(n.agent_id, n);
  let n = new Map(),
    r = [],
    i = new Map();
  for (let a of e) {
    let e = {
      entry: a,
      children: [],
      default_collapsed: !1
    };
    i.set(a.agent_id, e);
    let o = a.parent_agent_id;
    if (o != null && t.has(o) && o !== a.agent_id && !Helper_898_wj(t, a.agent_id, o)) {
      let t = n.get(o);
      t ?? (t = [], n.set(o, t)), t.push(e);
    } else r.push(e);
  }
  for (let [e, t] of n) i.get(e).children.push(...t);
  for (let e of i.values()) e.default_collapsed = e.children.length >= 2 && Helper_897_Cj(e);
  return r;
}

// ── FunctionDeclaration · Helper_896_Sj
export function Helper_896_Sj(e, t) {
  return t == null ? !1 : e.entry.agent_id === t || e.children.some(e => Helper_896_Sj(e, t));
}

// ── FunctionDeclaration · Helper_897_Cj
function Helper_897_Cj(e) {
  return e.entry.status !== `completed` && e.entry.status !== `failed` && e.entry.status !== `killed` ? !1 : e.children.every(Helper_897_Cj);
}

// ── FunctionDeclaration · Helper_898_wj
function Helper_898_wj(e, t, n) {
  let r = new Set(),
    i = n;
  for (; i != null && !r.has(i);) {
    if (i === t) return !0;
    r.add(i), i = e.get(i)?.parent_agent_id;
  }
  return !1;
}

// ── FunctionDeclaration · Helper_900_Ej
export function Helper_900_Ej(e) {
  return e <= 0 ? `刚刚` : e < 6e4 ? `${Math.max(1, Math.ceil(e / 1e3))} 秒` : e < 36e5 ? `${Math.floor(e / 6e4)} 分钟` : e < 864e5 ? `${Math.floor(e / 36e5)} 小时` : `${Math.floor(e / 864e5)} 天`;
}

// ── FunctionDeclaration · Helper_901_eM
export function Helper_901_eM(e, t = Helper_604_ox) {
  return e.isStreaming === !0 ? null : t(e.text);
}

// ── FunctionDeclaration · Helper_902_tM
export function Helper_902_tM(e) {
  let t = Helper_903_nM(Helper_604_ox(e)).split(`
`).map(e => e.replace(/[ \t]+$/g, ``));
  for (; t.length > 0 && t[0] === ``;) t.shift();
  for (; t.length > 0 && t[t.length - 1] === ``;) t.pop();
  return t.join(`
`).replace(/\n{3,}/g, `

`);
}

// ── FunctionDeclaration · Helper_903_nM
function Helper_903_nM(e) {
  let t = [];
  for (let n of e) {
    let e = Helper_904_rM(n, 0);
    e !== `` && t.push(e);
  }
  return t.join(`

`);
}

// ── FunctionDeclaration · Helper_904_rM
function Helper_904_rM(e, t) {
  switch (e.kind) {
    case `paragraph`:
    case `heading`:
      return Helper_907_oM(e.children);
    case `code_block`:
      return e.text.replace(/\n+$/, ``);
    case `list`:
      return Helper_905_iM(e, t);
    case `blockquote`:
      {
        let t = Helper_903_nM(e.children);
        return t === `` ? `` : t.split(`
`).map(e => e === `` ? `` : `  ${e}`).join(`
`);
      }
    case `table`:
      return [e.header, ...e.rows].map(e => e.map(e => Helper_907_oM(e).trim()).join(` | `)).join(`
`);
    case `hr`:
      return ``;
  }
}

// ── FunctionDeclaration · Helper_905_iM
function Helper_905_iM(e, t) {
  let n = `  `.repeat(t);
  return e.items.map((r, i) => {
    let a = e.ordered ? `${e.start + i}. ` : `- `;
    return Helper_906_aM(r.blocks, n, a, t);
  }).join(`
`);
}

// ── FunctionDeclaration · Helper_906_aM
function Helper_906_aM(e, t, n, r) {
  let i = [],
    a = !1;
  for (let o of e) {
    if (o.kind === `paragraph` && !a) {
      let e = Helper_907_oM(o.children).split(`
`);
      i.push(`${t}${n}${e[0]}`);
      for (let n of e.slice(1)) i.push(`${t}  ${n}`);
      a = !0;
      continue;
    }
    let e = Helper_904_rM(o, r + 1);
    if (e !== ``) {
      if (o.kind === `list`) i.push(e);else for (let n of e.split(`
`)) i.push(n === `` ? `` : `${t}  ${n}`);
    }
  }
  return a || i.unshift(`${t}${n.trimEnd()}`), i.join(`
`);
}

// ── FunctionDeclaration · Helper_907_oM
function Helper_907_oM(e) {
  let t = ``;
  for (let n of e) switch (n.kind) {
    case `text`:
    case `code`:
      t += n.text;
      break;
    case `math`:
      t += n.display ? `$$
${n.text}
$$` : `$${n.text}$`;
      break;
    case `bold`:
    case `italic`:
      t += Helper_907_oM(n.children);
      break;
    case `link`:
      {
        let e = Helper_907_oM(n.children);
        if (n.href === null) {
          t += e;
          break;
        }
        let r = e.trim();
        if (r === `` || r === n.href) {
          t += r === `` ? n.href : e.trimEnd();
          break;
        }
        t += `${e} (${n.href})`;
        break;
      }
    case `br`:
      t += `
`;
  }
  return t;
}

// ── FunctionDeclaration · Helper_908_sM
export function Helper_908_sM(e, t, n = 120) {
  return e < Math.max(t, n);
}

// ── VariableDeclaration · Util_909_cM, Util_909_lM, Util_909_uM
export var Util_909_cM = 76,
  Util_909_lM = 1600,
  Util_909_uM = 2400;

// ── FunctionDeclaration · Helper_910_dM
export function Helper_910_dM(e) {
  let t = e.parentElement;
  for (; t !== null;) {
    if (/(auto|scroll)/.test(window.getComputedStyle(t).overflowY)) return t;
    t = t.parentElement;
  }
  return null;
}

// ── FunctionDeclaration · Helper_926_mN
export function Helper_926_mN(e) {
  let t = e.local_command;
  if (t === void 0) return ``;
  let n = t.view,
    r = n?.summary ?? n?.title;
  if (r !== void 0 && r !== ``) return r.replace(/\s+/g, ` `).trim();
  for (let e of t.body.split(`
`)) {
    let t = e.replace(/\s+/g, ` `).trim();
    if (t !== ``) return t;
  }
  return ``;
}

// ── FunctionDeclaration · Helper_928_xN
function Helper_928_xN(e) {
  return e < 6e4 ? `${Math.max(1, Math.ceil(e / 1e3))}s` : e < 36e5 ? `${Math.floor(e / 6e4)}m` : `${Math.floor(e / 36e5)}h`;
}

// ── FunctionDeclaration · Helper_929_SN
function Helper_929_SN(e) {
  return e < 1e3 ? String(e) : e < 1e6 ? `${Math.round(e / 1e3)}k` : `${(e / 1e6).toFixed(1)}m`;
}

// ── FunctionDeclaration · Helper_930_CN
export function Helper_930_CN(e, t) {
  let n = e.trigger === `idle`;
  if (e.state === `live`) {
    let r = t !== void 0 && e.start_ms !== void 0 ? ` · ${Helper_928_xN(t - e.start_ms)}` : ``;
    return n ? `Compacting conversation (idle)…${r}` : `Compacting conversation…${r}`;
  }
  if (e.state === `unmatched`) return n ? `Compacting conversation (idle)` : `Compacting conversation`;
  if (e.ok === !1) return n ? `Idle compaction failed · conversation unchanged` : `Compaction failed`;
  let r = n ? `Compacted while idle` : `Compacted`;
  return e.preTokens !== void 0 && e.postTokens !== void 0 ? `${r} · ${Helper_929_SN(e.preTokens)} → ${Helper_929_SN(e.postTokens)} tokens` : r;
}

// ── FunctionDeclaration · Helper_934_sP
function Helper_934_sP(e, t, n) {
  if (t === ``) return;
  let r = e[e.length - 1];
  r !== void 0 && r.kind === n ? r.text += t : e.push({
    text: t,
    kind: n
  });
}

// ── FunctionDeclaration · Helper_935_cP
function Helper_935_cP(e) {
  return e >= `0` && e <= `9`;
}

// ── FunctionDeclaration · Helper_936_lP
function Helper_936_lP(e) {
  return e >= `a` && e <= `z` || e >= `A` && e <= `Z`;
}

// ── VariableDeclaration · Util_937_uP, Util_937_dP, Util_937_fP
var Util_937_uP = /[A-Za-z]+/y,
  Util_937_dP = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y,
  Util_937_fP = new Set([`true`, `false`, `null`]);

// ── FunctionDeclaration · Helper_938_pP
function Helper_938_pP(e) {
  return e === `"` || e === `-` || Helper_935_cP(e) || Helper_936_lP(e);
}

// ── FunctionDeclaration · Helper_939_mP
function Helper_939_mP(e) {
  let t = [],
    n = e.length,
    r = 0;
  for (; r < n;) {
    let i = e[r];
    if (i === `"`) {
      let i = r;
      for (r += 1; r < n;) {
        let t = e[r];
        if (t === `\\`) r = Math.min(r + 2, n);else if (r += 1, t === `"`) break;
      }
      let a = r;
      for (; a < n && (e[a] === ` ` || e[a] === `	`);) a += 1;
      Helper_934_sP(t, e.slice(i, r), e[a] === `:` ? `key` : `string`);
      continue;
    }
    if (i === `-` || Helper_935_cP(i)) {
      Util_937_dP.lastIndex = r;
      let n = Util_937_dP.exec(e);
      if (n !== null) {
        Helper_934_sP(t, n[0], `number`), r = Util_937_dP.lastIndex;
        continue;
      }
      Helper_934_sP(t, i, `plain`), r += 1;
      continue;
    }
    if (Helper_936_lP(i)) {
      Util_937_uP.lastIndex = r;
      let n = Util_937_uP.exec(e),
        a = n === null ? i : n[0];
      r = n === null ? r + 1 : Util_937_uP.lastIndex, Helper_934_sP(t, a, Util_937_fP.has(a) ? `keyword` : `plain`);
      continue;
    }
    let a = r + 1;
    for (; a < n && !Helper_938_pP(e[a]);) a += 1;
    Helper_934_sP(t, e.slice(r, a), `plain`), r = a;
  }
  return t;
}

// ── VariableDeclaration · Util_940_hP, Util_940_gP, Util_940_P
var Util_940_hP = /[A-Za-z_$][A-Za-z0-9_$]*/y,
  Util_940_gP = /\d+/y,
  Util_940_P = new Set(`if.then.else.elif.fi.for.while.until.do.done.case.esac.in.function.return.export.local.set.unset.source.alias.read.exit.break.continue.echo.printf.cd.pwd.test`.split(`.`));

// ── FunctionDeclaration · Helper_941_vP
function Helper_941_vP(e, t) {
  if (e[t] !== `#`) return !1;
  if (t === 0) return !0;
  let n = e[t - 1];
  return n === ` ` || n === `	` || n === `
` || n === `\r` || n === `;` || n === `|` || n === `&` || n === `(` || n === `)`;
}

// ── FunctionDeclaration · Helper_942_yP
function Helper_942_yP(e, t, n, r) {
  let i = e.length,
    a = t + 1;
  for (; a < i;) {
    let t = e[a];
    if (r && t === `\\`) a = Math.min(a + 2, i);else if (a += 1, t === n) break;
  }
  return a;
}

// ── FunctionDeclaration · Helper_943_bP
function Helper_943_bP(e) {
  return e === `#` || e === `'` || e === `"` || Helper_935_cP(e) || Helper_936_lP(e) || e === `_` || e === `$`;
}

// ── FunctionDeclaration · Helper_944_xP
function Helper_944_xP(e) {
  let t = [],
    n = e.length,
    r = 0;
  for (; r < n;) {
    let i = e[r];
    if (Helper_941_vP(e, r)) {
      let i = e.indexOf(`
`, r);
      i === -1 && (i = n), Helper_934_sP(t, e.slice(r, i), `comment`), r = i;
      continue;
    }
    if (i === `'` || i === `"`) {
      let n = Helper_942_yP(e, r, i, i === `"`);
      Helper_934_sP(t, e.slice(r, n), `string`), r = n;
      continue;
    }
    if (Helper_935_cP(i)) {
      Util_940_gP.lastIndex = r;
      let n = Util_940_gP.exec(e);
      Helper_934_sP(t, n === null ? i : n[0], `number`), r = n === null ? r + 1 : Util_940_gP.lastIndex;
      continue;
    }
    if (Helper_936_lP(i) || i === `_` || i === `$`) {
      Util_940_hP.lastIndex = r;
      let n = Util_940_hP.exec(e),
        a = n === null ? i : n[0];
      r = n === null ? r + 1 : Util_940_hP.lastIndex, Helper_934_sP(t, a, Util_940_P.has(a) ? `keyword` : `plain`);
      continue;
    }
    let a = r + 1;
    for (; a < n && !Helper_943_bP(e[a]);) a += 1;
    Helper_934_sP(t, e.slice(r, a), `plain`), r = a;
  }
  return t;
}

// ── VariableDeclaration · Util_945_SP, Util_945_CP, Util_945_wP
var Util_945_SP = /[A-Za-z_][A-Za-z0-9_]*/y,
  Util_945_CP = /\d+(?:\.\d+)?/y,
  Util_945_wP = new Set(`select.insert.update.delete.from.where.join.left.right.inner.outer.full.cross.on.group.by.order.having.limit.offset.and.or.not.null.create.table.index.view.values.set.into.as.distinct.count.sum.avg.min.max.case.when.then.else.end.union.all.desc.asc.like.in.is.exists.drop.alter.add.column.primary.foreign.references.default.begin.commit.rollback.transaction.with.returning.true.false`.split(`.`));

// ── FunctionDeclaration · Helper_946_TP
function Helper_946_TP(e, t) {
  let n = e.length,
    r = t + 1;
  for (; r < n;) {
    if (e[r] === `'`) {
      if (r + 1 < n && e[r + 1] === `'`) {
        r += 2;
        continue;
      }
      return r + 1;
    }
    r += 1;
  }
  return n;
}

// ── FunctionDeclaration · Helper_947_EP
function Helper_947_EP(e) {
  return e === `'` || e === `-` || e === `/` || e === `"` || Helper_935_cP(e) || Helper_936_lP(e) || e === `_`;
}

// ── FunctionDeclaration · Helper_948_eF
function Helper_948_eF(e) {
  let t = [],
    n = e.length,
    r = 0;
  for (; r < n;) {
    let i = e[r];
    if (i === `-` && e[r + 1] === `-`) {
      let i = e.indexOf(`
`, r);
      i === -1 && (i = n), Helper_934_sP(t, e.slice(r, i), `comment`), r = i;
      continue;
    }
    if (i === `/` && e[r + 1] === `*`) {
      let i = e.indexOf(`*/`, r + 2),
        a = i === -1 ? n : i + 2;
      Helper_934_sP(t, e.slice(r, a), `comment`), r = a;
      continue;
    }
    if (i === `'`) {
      let n = Helper_946_TP(e, r);
      Helper_934_sP(t, e.slice(r, n), `string`), r = n;
      continue;
    }
    if (i === `"`) {
      let n = Helper_942_yP(e, r, `"`, !1);
      Helper_934_sP(t, e.slice(r, n), `key`), r = n;
      continue;
    }
    if (Helper_935_cP(i)) {
      Util_945_CP.lastIndex = r;
      let n = Util_945_CP.exec(e);
      Helper_934_sP(t, n === null ? i : n[0], `number`), r = n === null ? r + 1 : Util_945_CP.lastIndex;
      continue;
    }
    if (Helper_936_lP(i) || i === `_`) {
      Util_945_SP.lastIndex = r;
      let n = Util_945_SP.exec(e),
        a = n === null ? i : n[0];
      r = n === null ? r + 1 : Util_945_SP.lastIndex, Helper_934_sP(t, a, Util_945_wP.has(a.toLowerCase()) ? `keyword` : `plain`);
      continue;
    }
    let a = r + 1;
    for (; a < n && !Helper_947_EP(e[a]);) a += 1;
    Helper_934_sP(t, e.slice(r, a), `plain`), r = a;
  }
  return t;
}

// ── FunctionDeclaration · Helper_949_tF
export function Helper_949_tF(e, t) {
  if (e === ``) return [];
  switch (t) {
    case `json`:
      return Helper_939_mP(e);
    case `shell`:
      return Helper_944_xP(e);
    case `sql`:
      return Helper_948_eF(e);
    default:
      return [{
        text: e,
        kind: `plain`
      }];
  }
}
