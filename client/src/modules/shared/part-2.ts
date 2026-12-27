// sessionDae/client/src/modules/shared/part-2.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：shared — 通用工具：排序/搜索/路径/格式化/剪贴板等纯函数与小组件。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import { DESIGN_TOKENS } from "./tokens.ts";
import { MarkedLexer, MarkedClass, markedDiffChars, markedDiffLines } from "../vendor/marked";
import { Helper_13_x, Helper_163_eo, Helper_367_lg, Helper_368_ug, Helper_428_m0, RandomUuid_, UploadResume } from "./part-1.ts";

// ── FunctionDeclaration · Helper_429_h0
function Helper_429_h0(e) {
  let t = Helper_428_m0();
  if (t == null) return [];
  let n = null;
  try {
    n = t.getItem(UploadResume + e);
  } catch {
    return [];
  }
  if (n == null) return [];
  try {
    let t = JSON.parse(n);
    if (!Array.isArray(t)) return [];
    let r = Date.now(),
      i = t.filter(e => typeof e == `object` && !!e && typeof e.upload_id == `string` && typeof e.fingerprint == `string` && typeof e.filename == `string` && typeof e.size == `number` && typeof e.updated_at == `number` && r - e.updated_at < 6048e5);
    return i.length !== t.length && Helper_430_g0(e, i), i;
  } catch {
    return [];
  }
}

// ── FunctionDeclaration · Helper_430_g0
function Helper_430_g0(e, t) {
  let n = Helper_428_m0();
  if (n == null) return !1;
  try {
    return n.setItem(UploadResume + e, JSON.stringify(t)), !0;
  } catch {
    return !1;
  }
}

// ── FunctionDeclaration · Helper_431_0
export function Helper_431_0(e, t) {
  Helper_430_g0(e, [...Helper_429_h0(e).filter(e => e.upload_id !== t.upload_id), {
    ...t,
    updated_at: Date.now()
  }]);
}

// ── FunctionDeclaration · Helper_432_v0
export function Helper_432_v0(e, t) {
  Helper_430_g0(e, Helper_429_h0(e).filter(e => e.upload_id !== t));
}

// ── FunctionDeclaration · Helper_433_y0
export function Helper_433_y0(e) {
  return Helper_429_h0(e);
}

// ── FunctionDeclaration · Helper_434_b0
export function Helper_434_b0(e, t) {
  return Helper_429_h0(e).find(e => e.fingerprint === t) ?? null;
}

// ── VariableDeclaration · Util_435_x0, Util_435_S0, Util_435_C0, Util_435_w0, Util_435_T0, Util_435_E0
export var Util_435_x0 = 3e4,
  Util_435_S0 = 3e3,
  Util_435_C0 = new Map(),
  Util_435_w0 = new Set(),
  Util_435_T0 = 0,
  Util_435_E0 = 5e3;

// ── FunctionDeclaration · Helper_436_ev
export function Helper_436_ev() {
  let e = Date.now();
  e - Util_435_T0 < Util_435_E0 || (Util_435_T0 = e, console.warn(`attachment: relay sessions (happy-*) have attachments disabled; upload rejected`));
}

// ── FunctionDeclaration · Helper_437_tv
export function Helper_437_tv(e, t) {
  let n = new Set(e);
  return n.delete(t), n;
}

// ── FunctionDeclaration · Helper_439_rv
export function Helper_439_rv(e) {
  return e.id === e.upload_id;
}

// ── FunctionDeclaration · Helper_440_iv
export function Helper_440_iv(e, t) {
  let n = e.findIndex(e => e.id === t.id);
  if (n === -1 && t.upload_id && (n = e.findIndex(e => e.upload_id === t.upload_id)), n === -1) return [...e, t];
  if (Helper_439_rv(t) && !Helper_439_rv(e[n])) return e;
  let r = e.slice();
  return r[n] = t, r;
}

// ── FunctionDeclaration · Helper_441_av
export function Helper_441_av(e, t, n) {
  let r = e,
    i = n?.file;
  return {
    id: e.id,
    upload_id: typeof r.upload_id == `string` ? r.upload_id : t,
    ...(typeof r.sha256 == `string` ? {
      sha256: r.sha256
    } : {}),
    filename: e.filename,
    display_name: typeof r.display_name == `string` ? r.display_name : e.filename,
    size: typeof r.size == `number` ? r.size : i?.size ?? 0,
    content_type: typeof r.content_type == `string` && r.content_type !== `` ? r.content_type : i?.type || `application/octet-stream`,
    is_image: typeof r.is_image == `boolean` ? r.is_image : i?.type.startsWith(`image/`) ?? !1,
    has_thumb: typeof r.has_thumb == `boolean` && r.has_thumb,
    created_at: typeof r.created_at == `number` ? r.created_at : Date.now()
  };
}

// ── FunctionDeclaration · Helper_445_dv
export function Helper_445_dv(e) {
  if (e === null) return null;
  if (e !== void 0) return e;
  try {
    return globalThis.localStorage === void 0 ? null : globalThis.localStorage;
  } catch {
    return null;
  }
}

// ── FunctionDeclaration · Helper_447_mv
export function Helper_447_mv(e) {
  if (e === null) return null;
  if (e !== void 0) return e;
  try {
    return globalThis.localStorage === void 0 ? null : globalThis.localStorage;
  } catch {
    return null;
  }
}

// ── FunctionDeclaration · Helper_449_gv
function Helper_449_gv(e) {
  let t = e.metadata?.input_restore?.input_id;
  return typeof t == `string` && t !== `` ? t : `ev:${e.id}`;
}

// ── FunctionDeclaration · Helper_450_v
export function Helper_450_v(e) {
  let t = !1;
  for (let n = e.length - 1; n >= 0; n--) {
    let r = e[n];
    if (r.type === `user_message`) {
      t = !0;
      continue;
    }
    let i = r.type === `system` ? r.metadata?.input_restore : void 0;
    if (i != null) return typeof i.text == `string` && Helper_163_eo(i.text) ? null : {
      key: Helper_449_gv(r),
      text: typeof i.text == `string` ? i.text : ``,
      superseded: t
    };
  }
  return null;
}

// ── VariableDeclaration · Util_455_ey, Util_455_ty
export var Util_455_ey = {
    send: () => {},
    is_open: () => !1,
    now: () => Date.now(),
    new_id: RandomUuid_,
    set_timer: (e, t) => setTimeout(e, t),
    clear_timer: e => clearTimeout(e)
  },
  Util_455_ty = null;

// ── VariableDeclaration · Util_459_iy, Util_459_ay
export var Util_459_iy = new Set(),
  Util_459_ay = new Set();

// ── FunctionDeclaration · Helper_460_oy
export function Helper_460_oy(e) {
  for (let t of [...Util_459_iy]) try {
    t(e);
  } catch {}
}

// ── FunctionDeclaration · Helper_461_sy
export function Helper_461_sy(e) {
  for (let t of [...Util_459_ay]) try {
    t(e);
  } catch {}
}

// ── VariableDeclaration · Helper_462_py
export function Helper_462_py() {
  return Date.now();
}

// ── VariableDeclaration · Util_462_cy, Util_462_ly, Util_462_uy, Util_462_dy, Util_462_fy
export var Util_462_cy = 2e3,
  Util_462_ly = 6e5,
  Util_462_uy = 500,
  Util_462_dy = new Map(),
  Util_462_fy = null;

// ── FunctionDeclaration · Helper_463_my
export function Helper_463_my() {
  Util_462_fy &&= (clearInterval(Util_462_fy), null), Util_462_dy.clear();
}

// ── VariableDeclaration · Util_467_vy
export var Util_467_vy = null;

// ── VariableDeclaration · Util_469_by, Util_469_xy, Util_469_Sy, Util_469_Cy, Util_469_wy, Util_469_Ty
export var Util_469_by = 1e4,
  Util_469_xy = 20,
  Util_469_Sy = 3,
  Util_469_Cy = 60,
  Util_469_wy = typeof window < `u` ? {
    schedule_raf: e => typeof requestAnimationFrame == `function` ? requestAnimationFrame(e) : setTimeout(e, 0),
    schedule_timer: (e, t) => setTimeout(e, t),
    cancel_raf: e => {
      typeof cancelAnimationFrame == `function` ? cancelAnimationFrame(e) : clearTimeout(e);
    },
    cancel_timer: e => clearTimeout(e),
    is_visible: () => typeof document < `u` && document.visibilityState === `visible`
  } : {
    schedule_raf: e => (e(), 0),
    schedule_timer: e => (e(), 0),
    cancel_raf: () => {},
    cancel_timer: () => {},
    is_visible: () => !0
  },
  Util_469_Ty = {
    queues: new Map(),
    scheduled: new Set(),
    handle: new Map()
  };

// ── FunctionDeclaration · Helper_472_t2
export function Helper_472_t2(e, t) {
  let n = Util_469_Ty.queues.get(e) ?? [];
  n.push(t), Util_469_Ty.queues.set(e, n);
}

// ── FunctionDeclaration · Helper_473_n2
export function Helper_473_n2(e) {
  let t = Util_469_Ty.handle.get(e);
  t && (t.kind === `raf` ? Util_469_wy.cancel_raf(t.handle) : Util_469_wy.cancel_timer(t.handle));
}

// ── VariableDeclaration · Util_474_r2, Util_474_i2
export var Util_474_r2 = new Set(),
  Util_474_i2 = new Set([`WAKE_SUBMIT_FAILED`, `MAX_ACTIVE_SESSIONS`, `SUBMIT_NOT_DELIVERED`, `SUBMIT_CONTENT_MISMATCH`]);

// ── FunctionDeclaration · Helper_489_b2
export function Helper_489_b2(e, t, n) {
  if (typeof n == `string` && n) return e?.find(e => e.id === t && e.sideRequestId === n);
}

// ── VariableDeclaration · Util_490_x2, Util_490_S2, Util_490_C2
export var Util_490_x2 = 0,
  Util_490_S2 = 1024,
  Util_490_C2 = new Map();

// ── FunctionDeclaration · Helper_491_w2
export function Helper_491_w2(e, t) {
  return `${e} ${t ?? ``}`;
}

// ── FunctionDeclaration · Helper_504_d4
export function Helper_504_d4(e) {
  try {
    let t = JSON.parse(localStorage.getItem(e) || `{}`),
      n = e => Array.isArray(e) ? e.filter(e => typeof e == `string` && !!e).map(Helper_13_x) : [];
    return {
      saved: n(t.saved),
      hidden: n(t.hidden)
    };
  } catch {
    return {
      saved: [],
      hidden: []
    };
  }
}

// ── FunctionDeclaration · Helper_505_f4
export function Helper_505_f4(e, t, n) {
  let {
      saved: r,
      hidden: i
    } = Helper_504_d4(e),
    a = new Set(i),
    o = new Set(r);
  for (let e of t) e && (n === `hide` ? (a.add(e), o.delete(e)) : (n === `add` && a.delete(e), a.has(e) || o.add(e)));
  let s = {
    saved: [...o],
    hidden: [...a]
  };
  (JSON.stringify(s) !== JSON.stringify({
    saved: r,
    hidden: i
  }) || n !== `remember`) && (localStorage.setItem(e, JSON.stringify(s)), window.dispatchEvent(new CustomEvent(`sessionDae-projects`, {
    detail: {
      key: e,
      path: n === `add` ? t[0] : null
    }
  })));
}

// ── FunctionDeclaration · Helper_511_y4
export function Helper_511_y4(e) {
  if (e.startsWith(`/Users/`)) {
    let t = e.slice(7),
      n = t.indexOf(`/`);
    return n >= 0 ? `~` + t.slice(n) : `~`;
  }
  if (e.startsWith(`/home/`)) {
    let t = e.slice(6),
      n = t.indexOf(`/`);
    return n >= 0 ? `~` + t.slice(n) : `~`;
  }
  return e === `/root` ? `~` : e.startsWith(`/root/`) ? `~` + e.slice(5) : e;
}

// ── FunctionDeclaration · Helper_514_S4
export function Helper_514_S4(e) {
  return e ? e.replace(/^claude-/, ``).replace(/^gemini-/, `gem-`) : ``;
}

// ── VariableDeclaration · Util_515_C4, Util_515_w4
var Util_515_C4 = `--:--`,
  Util_515_w4 = `scheduled · 等当前轮结束`;

// ── FunctionDeclaration · Helper_516_T4
function Helper_516_T4(e) {
  let t = new Date(e);
  return Math.floor(Date.UTC(t.getFullYear(), t.getMonth(), t.getDate()) / 864e5);
}

// ── FunctionDeclaration · Helper_517_E4
export function Helper_517_E4(e, t) {
  if (!e || e.length === 0) return null;
  let n = e[0];
  for (let t of e) t.nextRunAt < n.nextRunAt && (n = t);
  return {
    nextRunAt: n.nextRunAt,
    summary: n.summary,
    count: e.length,
    expired: n.nextRunAt <= t
  };
}

// ── FunctionDeclaration · Helper_518_e3
export function Helper_518_e3(e, t) {
  if (!Number.isFinite(e)) return Util_515_C4;
  let n = new Date(e),
    r = String(n.getHours()).padStart(2, `0`),
    i = String(n.getMinutes()).padStart(2, `0`),
    a = Helper_516_T4(e) - Helper_516_T4(t);
  return `${a > 0 ? `+${a}d ` : ``}${r}:${i}`;
}

// ── FunctionDeclaration · Helper_519_t3
export function Helper_519_t3(e, t) {
  if (e.expired) return Util_515_w4;
  let n = e.count > 1 ? ` +${e.count - 1}` : ``;
  return `scheduled ${Helper_518_e3(e.nextRunAt, t)} · ${e.summary}${n}`;
}

// ── VariableDeclaration · DESIGN_TOKENS, Util_520_n3
export { DESIGN_TOKENS };
export var Util_520_n3 = DESIGN_TOKENS.led_warning;

// ── FunctionDeclaration · Helper_521_r3
export function Helper_521_r3(e) {
  let t = /^var\((--sessionDae-[a-z0-9-]+)\)$/.exec(e);
  return t ? `rgba(var(${t[1]}-rgb), 0.5)` : e;
}

// ── FunctionDeclaration · Helper_522_i3
export function Helper_522_i3(e, t, n, r) {
  switch (e) {
    case `error`:
      return {
        color: DESIGN_TOKENS.error,
        pulse: !0
      };
    case `running`:
      return {
        color: DESIGN_TOKENS.led_success,
        pulse: !0
      };
    case `active`:
      return n > 0 ? {
        color: DESIGN_TOKENS.led_info,
        pulse: !0
      } : r > 0 ? {
        color: Util_520_n3,
        pulse: !0,
        slow: !0
      } : {
        color: DESIGN_TOKENS.led_success,
        pulse: !1
      };
    case `idle`:
      return n > 0 ? {
        color: DESIGN_TOKENS.led_info,
        pulse: !0
      } : r > 0 ? {
        color: Util_520_n3,
        pulse: !0,
        slow: !0
      } : {
        color: DESIGN_TOKENS.led_idle,
        pulse: !0
      };
    case `stopped`:
      return t != null && t !== 0 ? {
        color: DESIGN_TOKENS.error,
        pulse: !0
      } : {
        color: DESIGN_TOKENS.faint,
        pulse: !1
      };
    case `suspended`:
      return {
        color: DESIGN_TOKENS.led_info,
        pulse: !1
      };
    default:
      return {
        color: DESIGN_TOKENS.faint,
        pulse: !1
      };
  }
}

// ── VariableDeclaration · Util_530_f3, Util_530_p3
export var Util_530_f3 = `(max-width: 768px)`,
  Util_530_p3 = `(pointer: coarse) and (max-height: 500px)`;

// ── VariableDeclaration · Util_535_3, Util_535_v3, Util_535_y3, Util_535_b3
export var Util_535_3 = !1,
  Util_535_v3 = !1,
  Util_535_y3 = 8e3,
  Util_535_b3 = 1500;

// ── VariableDeclaration · OverlayRgb
export var OverlayRgb = {
  button: {
    width: 28,
    height: 28,
    padding: 0,
    background: `transparent`,
    border: `none`,
    borderRadius: 9999,
    color: DESIGN_TOKENS.ink_muted_48,
    cursor: `pointer`,
    display: `inline-flex`,
    alignItems: `center`,
    justifyContent: `center`,
    flexShrink: 0
  },
  button_open: {
    background: DESIGN_TOKENS.surface_chip,
    color: DESIGN_TOKENS.ink
  },
  menu: {
    position: `absolute`,
    top: 32,
    left: 0,
    width: 176,
    background: DESIGN_TOKENS.surface_pearl,
    border: `1px solid ${DESIGN_TOKENS.hairline}`,
    borderRadius: 10,
    boxShadow: `0 8px 24px rgba(var(--sessionDae-overlay-rgb), 0.28)`,
    padding: 5,
    zIndex: 60,
    display: `flex`,
    flexDirection: `column`
  },
  menu_label: {
    fontSize: 10,
    fontWeight: 600,
    letterSpacing: `0.5px`,
    textTransform: `uppercase`,
    color: DESIGN_TOKENS.faint,
    padding: `5px 9px 4px`
  },
  menu_item: {
    display: `flex`,
    alignItems: `center`,
    gap: 9,
    padding: `7px 9px`,
    borderRadius: 7,
    border: `none`,
    background: `transparent`,
    cursor: `pointer`,
    fontSize: 12.5,
    color: DESIGN_TOKENS.ink,
    textAlign: `left`,
    width: `100%`
  },
  swatch: {
    width: 18,
    height: 18,
    borderRadius: 5,
    border: `1px solid ${DESIGN_TOKENS.hairline}`,
    flexShrink: 0
  },
  menu_text: {
    flex: 1,
    textAlign: `left`
  },
  check: {
    color: DESIGN_TOKENS.primary,
    fontSize: 12
  }
};

// ── FunctionDeclaration · Helper_550_m6
export function Helper_550_m6(e) {
  if (!e || typeof e != `object`) return null;
  let t = e;
  return typeof t.local_count != `number` || typeof t.pending_count != `number` ? null : {
    local_count: t.local_count,
    cloud_count: typeof t.cloud_count == `number` ? t.cloud_count : 0,
    pending_count: t.pending_count,
    pending: Array.isArray(t.pending) ? t.pending : []
  };
}

// ── VariableDeclaration · Util_551_h6, Util_551_g6
var Util_551_h6 = new Set([`claude-md`, `agents-dir`, `skill-bar`, `hooks-dir`]),
  Util_551_g6 = new Set([`fresh-empty`, `fresh-non-empty`, `in-sync`, `local-ahead`, `cloud-ahead`, `diverged`, `base-stale`]);

// ── FunctionDeclaration · Helper_552_6
export function Helper_552_6(e) {
  if (!e || typeof e != `object`) return null;
  let t = e,
    n = t.source;
  if (n !== `cli` && n !== `cloud-summary` && n !== `none`) return null;
  let r = Array.isArray(t.slots) ? t.slots : [],
    i = [];
  for (let e of r) {
    if (!e || typeof e != `object`) continue;
    let t = e;
    if (typeof t.slot != `string` || !Util_551_h6.has(t.slot)) continue;
    let r = t.slot;
    if (n === `cli`) {
      if (typeof t.state != `string` || !Util_551_g6.has(t.state)) continue;
      i.push({
        slot: r,
        state: t.state,
        server_latest_ts: typeof t.server_latest_ts == `string` ? t.server_latest_ts : null,
        last_pulled_ts: typeof t.last_pulled_ts == `string` ? t.last_pulled_ts : null
      });
    } else n === `cloud-summary` && i.push({
      slot: r,
      latest_version_ts: typeof t.latest_version_ts == `string` ? t.latest_version_ts : null,
      version_count: typeof t.version_count == `number` ? t.version_count : 0
    });
  }
  return {
    available: t.available === !0 && n === `cli`,
    source: n,
    reason: typeof t.reason == `string` ? t.reason : void 0,
    slots: i
  };
}

// ── FunctionDeclaration · Helper_557_cb
export function Helper_557_cb(e) {
  let t = [];
  return e.claude_md && t.push(`claude-md`), e.agents_dir && t.push(`agents-dir`), e.skill_bar && t.push(`skill-bar`), e.hooks_dir && t.push(`hooks-dir`), {
    slots: t,
    push_items: e.installed === !0
  };
}

// ── FunctionDeclaration · Helper_558_lb
export function Helper_558_lb(e) {
  let t = null;
  for (let n of e) n.operation === `config-sync` && (t === null || n.updated_at > t.updated_at) && (t = n);
  return t;
}

// ── VariableDeclaration · Util_559_ub
var Util_559_ub = new Set([`config-sync`, `config-push`, `config-pull`]);

// ── FunctionDeclaration · Helper_560_db
export function Helper_560_db(e) {
  for (let t of e) if (t.status === `running` && Util_559_ub.has(t.operation)) return !0;
  return !1;
}

// ── FunctionDeclaration · Helper_561_fb
function Helper_561_fb(e, t) {
  let n = e.items;
  if (!Array.isArray(n)) return null;
  for (let e of n) if (e && typeof e == `object` && e.slug === t) return e;
  return null;
}

// ── FunctionDeclaration · Helper_562_pb
function Helper_562_pb(e) {
  if (!e) return null;
  let t = e.error;
  if (!t || typeof t != `object`) return null;
  let n = t.code;
  return typeof n != `string` || n.length === 0 ? null : n;
}

// ── FunctionDeclaration · Helper_563_mb
export function Helper_563_mb(e, t) {
  return Helper_562_pb(Helper_561_fb(e, t)) ?? `UNKNOWN`;
}

// ── FunctionDeclaration · Helper_567_vb
function Helper_567_vb(e) {
  if (!e) return null;
  let t = e.version_ts;
  return typeof t != `string` || t.length === 0 ? null : t;
}

// ── FunctionDeclaration · Helper_568_yb
export function Helper_568_yb(e) {
  if (!e) return null;
  let t = e.error;
  if (!t || typeof t != `object`) return null;
  let n = t.code;
  return typeof n != `string` || n.length === 0 ? null : n;
}

// ── FunctionDeclaration · Helper_569_bb
export function Helper_569_bb(e, t) {
  if (!e) return {
    outcome: `none`,
    code: null,
    version_ts: null
  };
  if (e.status === `running`) return {
    outcome: `pending`,
    code: null,
    version_ts: null
  };
  let n = Helper_561_fb(e, t);
  if (n) {
    let e = Helper_562_pb(n);
    return e === null ? n.status === `error` ? {
      outcome: `failed`,
      code: `UNKNOWN`,
      version_ts: null
    } : n.status === `running` ? {
      outcome: `pending`,
      code: null,
      version_ts: null
    } : {
      outcome: `succeeded`,
      code: null,
      version_ts: Helper_567_vb(n)
    } : {
      outcome: `failed`,
      code: e,
      version_ts: null
    };
  }
  let r = Helper_568_yb(e);
  return r === null ? {
    outcome: `failed`,
    code: `UNKNOWN`,
    version_ts: null
  } : {
    outcome: `failed`,
    code: r,
    version_ts: null
  };
}

// ── FunctionDeclaration · Helper_570_xb
export function Helper_570_xb(e, t, n) {
  let r = null;
  for (let i of e) i.operation === `config-push` && i.slug === t && i.created_at > n && (r === null || i.created_at > r.created_at) && (r = i);
  return r;
}

// ── FunctionDeclaration · Helper_572_Cb
function Helper_572_Cb(e, t, n) {
  let r = e ? Helper_561_fb(e, t) : null;
  if (!r) return {
    text: `未同步`,
    tone: `idle`
  };
  let i = Helper_562_pb(r);
  if (i !== null) {
    if (i === `OVERWRITE_CONFLICT`) {
      let e = Helper_569_bb(n, t);
      return e.outcome === `succeeded` ? {
        text: Helper_578_n8(e.version_ts),
        tone: `done`
      } : e.outcome === `failed` ? {
        text: `✗ 失败 ${e.code ?? `UNKNOWN`}`,
        tone: `error`
      } : e.outcome === `pending` ? {
        text: `强推中…`,
        tone: `running`
      } : {
        text: `✗ 冲突`,
        tone: `error`
      };
    }
    return {
      text: `✗ 失败 ${i}`,
      tone: `error`
    };
  }
  return r.status === `running` ? {
    text: `同步中`,
    tone: `running`
  } : r.status === `error` ? {
    text: `✗ 失败 UNKNOWN`,
    tone: `error`
  } : {
    text: `✓ 完成 ${Helper_580_i8(e ? e.updated_at : 0)}`,
    tone: `done`
  };
}

// ── VariableDeclaration · UpdateVersion
var UpdateVersion = {
  "in-sync": {
    text: `✓ 已同步`,
    tone: `done`
  },
  "local-ahead": {
    text: `↑ 本地有变更`,
    tone: `running`
  },
  "cloud-ahead": {
    text: `↓ 云端有更新`,
    tone: `running`
  },
  diverged: {
    text: `⚠ 本地与云端都有变更`,
    tone: `error`
  },
  "fresh-empty": {
    text: `未同步`,
    tone: `idle`
  },
  "fresh-non-empty": {
    text: `云端已有版本，本地未初始化`,
    tone: `idle`
  },
  "base-stale": {
    text: `需重新拉取`,
    tone: `error`
  }
};

// ── FunctionDeclaration · Helper_574_Tb
function Helper_574_Tb(e, t = Date.now()) {
  let n = new Date(e).getTime();
  if (!Number.isFinite(n)) return e;
  let r = t - n;
  if (r < 6e4) return `刚刚`;
  let i = Math.floor(r / 6e4);
  if (i < 60) return `${i} 分钟前`;
  let a = Math.floor(i / 60);
  return a < 24 ? `${a} 小时前` : `${Math.floor(a / 24)} 天前`;
}

// ── FunctionDeclaration · Helper_575_Eb
function Helper_575_Eb(e, t = Date.now()) {
  return e.latest_version_ts ? {
    text: `云端最新 ${Helper_574_Tb(e.latest_version_ts, t)}`,
    tone: `idle`
  } : {
    text: `云端从未推送`,
    tone: `idle`
  };
}

// ── FunctionDeclaration · Helper_576_e8
function Helper_576_e8(e) {
  return `state` in e;
}

// ── FunctionDeclaration · Status_
export function Status_(e) {
  let {
    sync_job: t,
    slot: n,
    force_job: r,
    config_status: i
  } = e;
  if (t && t.status === `running`) return Helper_572_Cb(t, n, r);
  if (t) {
    let e = Helper_561_fb(t, n);
    if (Helper_562_pb(e) !== null || e?.status === `error`) return Helper_572_Cb(t, n, r);
  }
  if (i?.available) {
    let e = i.slots.find(e => e.slot === n);
    if (e && Helper_576_e8(e)) return UpdateVersion[e.state];
  }
  if (i && i.source === `cloud-summary`) {
    let t = i.slots.find(e => e.slot === n);
    if (t && !Helper_576_e8(t)) return Helper_575_Eb(t, e.now_ms ?? Date.now());
  }
  return t && Helper_561_fb(t, n) ? Helper_572_Cb(t, n, r) : {
    text: `状态未知`,
    tone: `idle`
  };
}

// ── FunctionDeclaration · Helper_578_n8
export function Helper_578_n8(e) {
  return e ? `✓ 已强推，v${e}` : `✓ 已强推`;
}

// ── FunctionDeclaration · Helper_580_i8
export function Helper_580_i8(e) {
  if (!e) return ``;
  try {
    let t = new Date(e);
    return `${String(t.getHours()).padStart(2, `0`)}:${String(t.getMinutes()).padStart(2, `0`)}`;
  } catch {
    return ``;
  }
}

// ── VariableDeclaration · Util_581_a8, Util_581_o8
export var Util_581_a8 = 400,
  Util_581_o8 = 12e4;

// ── FunctionDeclaration · Helper_582_s8
export function Helper_582_s8(e) {
  return new Promise(t => setTimeout(t, e));
}

// ── FunctionDeclaration · Stop_2
export async function Stop_2(e, t) {
  if (e.slots.length > 0) {
    let n = await t.StartConfigSyncSlots(e.slots),
      r = n && typeof n.job_id == `string` ? n.job_id : ``;
    if (r && !(await t.WaitForJobTerminal(r))) {
      t.OnError?.(`配置同步超时未完成，已停止后续步骤`);
      return;
    }
  }
  e.push_items && (await t.StartSyncItemsPush(), await t.LoadSyncItemsStatus());
}

// ── FunctionDeclaration · Helper_588_p8
export function Helper_588_p8(e, t) {
  return `${e}:${t}`;
}

// ── VariableDeclaration · Util_594_C8
export var Util_594_C8 = {
  container: {
    display: `flex`,
    alignItems: `center`,
    gap: 6,
    fontSize: 12
  },
  label: {
    color: DESIGN_TOKENS.ink,
    whiteSpace: `nowrap`
  },
  bar_outer: {
    flex: 1,
    height: 6,
    background: DESIGN_TOKENS.hairline,
    borderRadius: 3,
    overflow: `hidden`,
    minWidth: 60
  },
  bar_inner: {
    height: `100%`,
    background: DESIGN_TOKENS.primary,
    borderRadius: 3,
    transition: `width 0.2s ease`
  },
  pct: {
    color: DESIGN_TOKENS.ink_muted_48,
    whiteSpace: `nowrap`
  },
  done: {
    color: DESIGN_TOKENS.success,
    fontSize: 12,
    fontWeight: 600
  },
  error_container: {
    display: `flex`,
    flexDirection: `column`,
    gap: 6,
    alignItems: `flex-start`
  },
  error: {
    color: DESIGN_TOKENS.error,
    fontSize: 12,
    fontWeight: 600
  },
  path_list: {
    margin: `2px 0 0 0`,
    paddingLeft: 18,
    color: DESIGN_TOKENS.error,
    fontSize: 11,
    lineHeight: 1.4
  },
  path_item: {
    color: DESIGN_TOKENS.error
  },
  path_more: {
    color: DESIGN_TOKENS.ink_muted_48,
    fontStyle: `italic`
  },
  force_btn: {
    padding: `3px 12px`,
    background: DESIGN_TOKENS.error,
    border: `none`,
    borderRadius: 9999,
    color: DESIGN_TOKENS.on_primary,
    fontSize: 11,
    cursor: `pointer`
  },
  confirm_box: {
    padding: 6,
    border: `1px solid ${DESIGN_TOKENS.error}`,
    borderRadius: 6,
    background: Helper_368_ug(DESIGN_TOKENS.error, .08),
    display: `flex`,
    flexDirection: `column`,
    gap: 4,
    maxWidth: 360
  },
  confirm_msg: {
    fontSize: 11,
    color: DESIGN_TOKENS.ink,
    lineHeight: 1.5
  },
  confirm_btns: {
    display: `flex`,
    gap: 6
  },
  confirm_ok_btn: {
    padding: `3px 12px`,
    background: DESIGN_TOKENS.error,
    border: `none`,
    borderRadius: 9999,
    color: DESIGN_TOKENS.on_primary,
    fontSize: 11,
    cursor: `pointer`
  },
  confirm_cancel_btn: {
    padding: `3px 12px`,
    background: DESIGN_TOKENS.surface_tile,
    border: `1px solid ${DESIGN_TOKENS.hairline}`,
    borderRadius: 9999,
    color: DESIGN_TOKENS.ink,
    fontSize: 11,
    cursor: `pointer`
  }
};

// ── FunctionDeclaration · Helper_596_T8
export function Helper_596_T8(e, t, n) {
  return e.find(e => e.kind === t && e.slug === n);
}

// ── FunctionDeclaration · Helper_597_E8
export function Helper_597_E8(e) {
  let t = null;
  for (let n of e) n.operation === `sync` && (t === null || n.updated_at > t.updated_at) && (t = n);
  return t;
}

// ── VariableDeclaration · OverlayRgb_nx, OverlayRgb_rx
export var OverlayRgb_nx = {
    container: {
      display: `flex`,
      flexDirection: `column`,
      gap: 10
    },
    header: {
      display: `flex`,
      justifyContent: `flex-end`,
      gap: 6
    },
    update_all_btn: {
      padding: `4px 14px`,
      background: DESIGN_TOKENS.primary,
      border: `none`,
      borderRadius: 9999,
      color: DESIGN_TOKENS.on_primary,
      fontSize: 12,
      cursor: `pointer`
    },
    update_all_btn_disabled: {
      padding: `4px 14px`,
      background: DESIGN_TOKENS.surface_tile,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 9999,
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 12,
      cursor: `default`
    },
    pull_btn: {
      padding: `4px 14px`,
      background: DESIGN_TOKENS.surface_tile,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 9999,
      color: DESIGN_TOKENS.ink,
      fontSize: 12,
      cursor: `pointer`
    },
    sync_toast: {
      fontSize: 12,
      color: DESIGN_TOKENS.ink_muted_48,
      padding: `2px 0`
    },
    plan_container: {
      display: `flex`,
      flexDirection: `column`,
      gap: 6,
      marginTop: 4
    },
    plan_pre: {
      background: DESIGN_TOKENS.surface_tile,
      padding: 8,
      borderRadius: 4,
      fontSize: 11,
      fontFamily: `monospace`,
      whiteSpace: `pre`,
      overflow: `auto`,
      maxHeight: 240,
      margin: 0
    },
    plan_btn: {
      padding: `4px 14px`,
      background: DESIGN_TOKENS.primary,
      border: `none`,
      borderRadius: 9999,
      color: DESIGN_TOKENS.on_primary,
      fontSize: 12,
      cursor: `pointer`,
      alignSelf: `flex-start`
    },
    card_list: {
      display: `flex`,
      flexDirection: `column`,
      gap: 6,
      maxHeight: 360,
      overflow: `auto`
    },
    card: {
      padding: 10,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 8,
      display: `flex`,
      flexDirection: `column`,
      gap: 4,
      cursor: `default`
    },
    card_header: {
      display: `flex`,
      justifyContent: `space-between`,
      alignItems: `center`
    },
    card_name: {
      fontSize: 13,
      fontWeight: 600,
      color: DESIGN_TOKENS.ink
    },
    card_kind: {
      fontSize: 10,
      color: DESIGN_TOKENS.ink_muted_48
    },
    card_meta: {
      display: `flex`,
      gap: 8,
      alignItems: `center`,
      flexWrap: `wrap`
    },
    card_version: {
      fontSize: 11,
      color: DESIGN_TOKENS.ink
    },
    card_latest: {
      fontSize: 11,
      color: DESIGN_TOKENS.ink_muted_48
    },
    updatable_badge: {
      padding: `1px 6px`,
      background: Helper_368_ug(DESIGN_TOKENS.warning, .12),
      borderRadius: 9999,
      color: DESIGN_TOKENS.warning,
      fontSize: 10
    },
    btn_group: {
      display: `flex`,
      gap: 6
    },
    update_btn: {
      padding: `3px 12px`,
      background: DESIGN_TOKENS.success,
      border: `none`,
      borderRadius: 9999,
      color: DESIGN_TOKENS.on_primary,
      fontSize: 11,
      cursor: `pointer`
    },
    uninstall_btn: {
      padding: `3px 12px`,
      background: DESIGN_TOKENS.surface_tile,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 9999,
      color: DESIGN_TOKENS.error,
      fontSize: 11,
      cursor: `pointer`
    },
    empty: {
      padding: 20,
      textAlign: `center`,
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 12
    },
    confirm_overlay: {
      position: `fixed`,
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      background: `rgba(var(--sessionDae-overlay-rgb), 0.4)`,
      display: `flex`,
      alignItems: `center`,
      justifyContent: `center`,
      zIndex: 1e3
    },
    confirm_dialog: {
      background: DESIGN_TOKENS.surface_pearl,
      borderRadius: 12,
      padding: 20,
      maxWidth: 420,
      display: `flex`,
      flexDirection: `column`,
      gap: 12
    },
    confirm_text: {
      fontSize: 13,
      color: DESIGN_TOKENS.ink,
      lineHeight: 1.5
    },
    confirm_btn_row: {
      display: `flex`,
      gap: 8,
      justifyContent: `flex-end`
    },
    confirm_btn: {
      padding: `4px 14px`,
      background: DESIGN_TOKENS.surface_tile,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 9999,
      color: DESIGN_TOKENS.ink,
      fontSize: 12,
      cursor: `pointer`
    },
    confirm_btn_primary: {
      padding: `4px 14px`,
      background: DESIGN_TOKENS.primary,
      border: DESIGN_TOKENS.primary,
      borderRadius: 9999,
      color: DESIGN_TOKENS.on_primary,
      fontSize: 12,
      cursor: `pointer`,
      fontWeight: 600
    }
  },
  OverlayRgb_rx = new MarkedClass();

// ── FunctionDeclaration · Helper_602_ix
export function Helper_602_ix(e, t) {
  let n = Helper_603_ax(e.raw);
  if (n === e.raw.length) return e;
  let r = e.raw.slice(0, n);
  for (let e = ``; r !== `` && r !== e;) {
    e = r;
    let n = t.exec(r);
    n !== null && n.index === 0 && (r = n[0]);
  }
  if (r === `` || function (e) {
    let t = e.replace(/^([a-z][a-z0-9+.-]*:\/\/|www\.)/i, ``);
    return t !== `` && !/[/?#]/.test(t) && !t.includes(`.`);
  }(r)) return;
  let i = e.href.endsWith(e.raw) ? e.href.slice(0, e.href.length - e.raw.length) : ``;
  return {
    type: `link`,
    raw: r,
    text: r,
    href: i + r,
    tokens: [{
      type: `text`,
      raw: r,
      text: r
    }]
  };
}

// ── FunctionDeclaration · Helper_603_ax
function Helper_603_ax(e) {
  for (let t = 0; t < e.length; t++) if (e.charCodeAt(t) > 126) return t;
  return e.length;
}

// ── FunctionDeclaration · Helper_604_ox
export function Helper_604_ox(e) {
  return Helper_605_sx(OverlayRgb_rx.lexer(e));
}

// ── FunctionDeclaration · Helper_605_sx
function Helper_605_sx(e) {
  let t = [];
  for (let n of e) switch (n.type) {
    case `paragraph`:
      {
        let e = Helper_606_cx(n.tokens);
        e.length > 0 && t.push({
          kind: `paragraph`,
          children: e
        });
        break;
      }
    case `heading`:
      {
        let e = n;
        t.push({
          kind: `heading`,
          depth: e.depth,
          children: Helper_606_cx(e.tokens)
        });
        break;
      }
    case `code`:
      {
        let e = n;
        t.push({
          kind: `code_block`,
          text: e.text,
          lang: e.lang === `` ? void 0 : e.lang
        });
        break;
      }
    case `hr`:
      t.push({
        kind: `hr`
      });
      break;
    case `text`:
      {
        let e = n,
          r = e.tokens === void 0 ? Helper_606_cx([n]) : Helper_606_cx(e.tokens);
        r.length > 0 && t.push({
          kind: `paragraph`,
          children: r
        });
        break;
      }
    case `list`:
      {
        let e = n;
        t.push({
          kind: `list`,
          ordered: e.ordered,
          start: e.ordered && typeof e.start == `number` ? e.start : 1,
          items: e.items.map(e => ({
            blocks: Helper_605_sx(e.tokens)
          }))
        });
        break;
      }
    case `blockquote`:
      {
        let e = Helper_605_sx(n.tokens);
        e.length > 0 && t.push({
          kind: `blockquote`,
          children: e
        });
        break;
      }
    case `table`:
      {
        let e = n;
        t.push({
          kind: `table`,
          align: e.align,
          header: e.header.map(e => Helper_606_cx(e.tokens)),
          rows: e.rows.map(e => e.map(e => Helper_606_cx(e.tokens)))
        });
        break;
      }
    case `mathBlock`:
      {
        let e = n;
        t.push({
          kind: `paragraph`,
          children: [{
            kind: `math`,
            text: String(e.text ?? ``),
            display: !0
          }]
        });
      }
  }
  return t;
}

// ── FunctionDeclaration · Helper_606_cx
function Helper_606_cx(e, t = !1) {
  let n = [],
    r = e => {
      if (e === ``) return;
      let t = n[n.length - 1];
      t !== void 0 && t.kind === `text` ? t.text += e : n.push({
        kind: `text`,
        text: e
      });
    };
  for (let i of e ?? []) switch (i.type) {
    case `text`:
    case `escape`:
      r(i.text);
      break;
    case `codespan`:
      {
        let e = i.text,
          r = t ? null : Helper_607_lx(e);
        n.push(r === null ? {
          kind: `code`,
          text: e
        } : {
          kind: `link`,
          href: Helper_608_ux(r),
          children: [{
            kind: `code`,
            text: e.trim()
          }]
        });
        break;
      }
    case `strong`:
      n.push({
        kind: `bold`,
        children: Helper_606_cx(i.tokens, t)
      });
      break;
    case `em`:
      n.push({
        kind: `italic`,
        children: Helper_606_cx(i.tokens, t)
      });
      break;
    case `br`:
      n.push({
        kind: `br`
      });
      break;
    case `mathInline`:
      {
        let e = i;
        n.push({
          kind: `math`,
          text: String(e.text ?? ``),
          display: e.display === !0
        });
        break;
      }
    case `link`:
      {
        let e = i,
          t = /^mailto:(.*)$/i.exec(e.href);
        if (t !== null) {
          r(t[1]);
          break;
        }
        n.push({
          kind: `link`,
          href: Helper_608_ux(e.href),
          ...(/^(?:file:\/\/\/|[a-z]:[\\/]|\/?[^:/?#]+\/|[^:/]+\.[a-z0-9]+(?:#L\d+|:\d+)?$)/i.test(e.href) && !/^\/\//.test(e.href) ? {
            fileRef: e.href
          } : {}),
          children: Helper_606_cx(e.tokens, !0)
        });
        break;
      }
    case `image`:
      r(i.href);
  }
  return n;
}

// ── FunctionDeclaration · Helper_607_lx
function Helper_607_lx(e) {
  let t = e.trim();
  return t === `` || /\s/.test(t) || !/^https?:\/\//i.test(t) ? null : Helper_608_ux(t);
}

// ── FunctionDeclaration · Helper_608_ux
export function Helper_608_ux(e) {
  let t;
  try {
    t = new URL(e);
  } catch {
    return null;
  }
  return t.protocol === `http:` || t.protocol === `https:` ? e : null;
}

// ── VariableDeclaration · Util_612_mx, Util_612_hx, Util_612_gx
export var Util_612_mx = {
    container: {
      display: `flex`,
      flexDirection: `column`,
      gap: 12,
      padding: `8px 0`
    },
    header: {
      display: `flex`,
      alignItems: `center`,
      gap: 8
    },
    back_btn: {
      padding: `4px 10px`,
      background: DESIGN_TOKENS.surface_tile,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 9999,
      color: DESIGN_TOKENS.ink,
      fontSize: 12,
      cursor: `pointer`
    },
    title: {
      fontSize: 16,
      fontWeight: 600,
      color: DESIGN_TOKENS.ink
    },
    meta: {
      display: `flex`,
      gap: 8,
      alignItems: `center`,
      flexWrap: `wrap`
    },
    version: {
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 12
    },
    installed_badge: {
      padding: `2px 8px`,
      background: Helper_368_ug(DESIGN_TOKENS.success, .12),
      borderRadius: 9999,
      color: DESIGN_TOKENS.success,
      fontSize: 11
    },
    updatable_badge: {
      padding: `2px 8px`,
      background: Helper_368_ug(DESIGN_TOKENS.warning, .12),
      borderRadius: 9999,
      color: DESIGN_TOKENS.warning,
      fontSize: 11
    },
    readme: {
      color: DESIGN_TOKENS.ink,
      fontSize: 13,
      lineHeight: 1.6,
      maxHeight: 300,
      overflow: `auto`
    },
    actions: {
      display: `flex`,
      alignItems: `center`,
      gap: 8
    },
    btn_group: {
      display: `flex`,
      gap: 8
    },
    install_btn: {
      padding: `6px 16px`,
      background: DESIGN_TOKENS.primary,
      border: `none`,
      borderRadius: 9999,
      color: DESIGN_TOKENS.on_primary,
      fontSize: 13,
      cursor: `pointer`
    },
    update_btn: {
      padding: `6px 16px`,
      background: DESIGN_TOKENS.success,
      border: `none`,
      borderRadius: 9999,
      color: DESIGN_TOKENS.on_primary,
      fontSize: 13,
      cursor: `pointer`
    },
    uninstall_btn: {
      padding: `6px 16px`,
      background: DESIGN_TOKENS.surface_tile,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 9999,
      color: DESIGN_TOKENS.error,
      fontSize: 13,
      cursor: `pointer`
    }
  },
  Util_612_hx = {
    code: {
      background: DESIGN_TOKENS.surface_tile,
      padding: `1px 4px`,
      borderRadius: 3,
      fontSize: 12,
      fontFamily: `monospace`
    }
  },
  Util_612_gx = {
    paragraph: {
      margin: `8px 0`
    },
    heading: {
      margin: `12px 0 6px`,
      fontWeight: 600
    },
    code_block: {
      background: DESIGN_TOKENS.surface_tile,
      padding: 10,
      borderRadius: 6,
      fontSize: 12,
      fontFamily: `monospace`,
      overflow: `auto`,
      margin: `8px 0`
    },
    list: {
      margin: `8px 0`,
      paddingLeft: 20
    },
    blockquote: {
      borderLeft: `3px solid ${DESIGN_TOKENS.hairline}`,
      paddingLeft: 12,
      margin: `8px 0`,
      color: DESIGN_TOKENS.ink_muted_48
    },
    hr: {
      border: `none`,
      borderTop: `1px solid ${DESIGN_TOKENS.hairline}`,
      margin: `12px 0`
    },
    table: {
      borderCollapse: `collapse`,
      width: `100%`,
      fontSize: 12,
      margin: `8px 0`
    },
    th: {
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      padding: `4px 8px`,
      textAlign: `left`
    },
    td: {
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      padding: `4px 8px`
    }
  };

// ── VariableDeclaration · ModelSelect_yx, ModelSelect_bx, ModelSelect_xx, ModelSelect_Sx, ModelSelect_Cx, ModelSelect_wx
export var ModelSelect_yx = {
    container: {
      display: `flex`,
      flexDirection: `column`,
      gap: 10,
      height: `100%`
    },
    loading: {
      padding: 40,
      textAlign: `center`,
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 13
    },
    gate: {
      padding: 30,
      display: `flex`,
      flexDirection: `column`,
      gap: 10,
      alignItems: `center`
    },
    gate_title: {
      fontSize: 15,
      fontWeight: 600,
      color: DESIGN_TOKENS.ink
    },
    gate_desc: {
      fontSize: 12,
      color: DESIGN_TOKENS.ink_muted_48,
      textAlign: `center`,
      lineHeight: 1.5
    },
    retry_btn: {
      padding: `6px 18px`,
      background: DESIGN_TOKENS.primary,
      border: `none`,
      borderRadius: 9999,
      color: DESIGN_TOKENS.on_primary,
      fontSize: 12,
      cursor: `pointer`
    },
    tabs: {
      display: `flex`,
      gap: 4,
      borderBottom: `1px solid ${DESIGN_TOKENS.hairline}`,
      paddingBottom: 6
    },
    tab: {
      padding: `4px 14px`,
      background: `transparent`,
      border: `none`,
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 12,
      cursor: `pointer`
    },
    tab_active: {
      padding: `4px 14px`,
      background: `transparent`,
      border: `none`,
      borderBottom: `2px solid ${DESIGN_TOKENS.primary}`,
      color: DESIGN_TOKENS.primary,
      fontSize: 12,
      cursor: `pointer`,
      fontWeight: 600
    },
    tab_content: {
      flex: 1,
      overflow: `auto`
    }
  },
  ModelSelect_bx = [`opus`, `sonnet`, `haiku`],
  ModelSelect_xx = {
    opus: `Opus 族`,
    sonnet: `Sonnet 族`,
    haiku: `Haiku 族`
  },
  ModelSelect_Sx = `主模型`,
  ModelSelect_Cx = `模型不存在,请重新选择模型`,
  ModelSelect_wx = `屏蔽 auto mode server`;

// ── FunctionDeclaration · Helper_616_Tx
export function Helper_616_Tx(e, t, n) {
  if (n) return !0;
  let r = (t || ``).trim();
  return !r || function (e, t) {
    let n = (t || ``).trim();
    return !n || !e || e.length === 0 ? !1 : !function (e, t) {
      return (e || []).some(e => e && e.id === t);
    }(e, n);
  }(e, r);
}

// ── FunctionDeclaration · Helper_618_e5
export function Helper_618_e5(e) {
  let t = e?.models,
    n = {};
  for (let e of ModelSelect_bx) {
    let r = t?.[e];
    n[e] = typeof r == `string` ? r : ``;
  }
  return n;
}

// ── FunctionDeclaration · Helper_619_t5
export function Helper_619_t5(e, t, n) {
  let r = {};
  for (let t of ModelSelect_bx) r[t] = (e[t] || ``).trim();
  let i = {};
  return t !== void 0 && (i.model = t.trim()), n !== void 0 && (i.auto_mode_server_blocked = n), {
    ...r,
    ...i
  };
}

// ── FunctionDeclaration · Helper_620_n5
export function Helper_620_n5(e) {
  return e?.auto_mode_server_blocked === !0;
}

// ── FunctionDeclaration · Helper_624_s5
export function Helper_624_s5(e) {
  let t = e?.main_model;
  return typeof t == `string` ? t : ``;
}

// ── FunctionDeclaration · Helper_625_c5
export function Helper_625_c5(e) {
  let t = e?.model;
  return typeof t == `string` ? t : ``;
}

// ── FunctionDeclaration · Helper_626_l5
export function Helper_626_l5(e, t = !1, n = !1) {
  let r = {
    model: t ? `` : (e || ``).trim()
  };
  return t === n ? r : {
    ...r,
    personal: t
  };
}

// ── FunctionDeclaration · Helper_627_u5
export function Helper_627_u5(e, t) {
  return t !== null && (e || ``) !== (t || ``);
}

// ── VariableDeclaration · Util_628_d5, Util_628_f5
var Util_628_d5 = [`low`, `medium`, `high`, `xhigh`, `max`],
  Util_628_f5 = [`low`, `medium`, `high`, `max`];

// ── FunctionDeclaration · Helper_629_p5
export function Helper_629_p5(e) {
  if (!Array.isArray(e) || e.length === 0) return [...Util_628_f5];
  let t = [];
  for (let n of Util_628_d5) e.includes(n) && t.push(n);
  let n = e.filter(e => !Util_628_d5.includes(e) && e !== `none`),
    r = e.includes(`none`) ? [`none`] : [];
  return [...t, ...n, ...r];
}

// ── FunctionDeclaration · Helper_635_x5
export function Helper_635_x5(e, t, n) {
  let r = {
      ...e
    },
    i = (t || ``).trim();
  if (!i) return r;
  let a = (n || ``).trim();
  return a === `` ? delete r[i] : r[i] = a, r;
}

// ── FunctionDeclaration · Helper_636_S5
export function Helper_636_S5(e, t) {
  if (typeof t != `string` || !Object.prototype.hasOwnProperty.call(e, t)) return ``;
  let n = e[t];
  return typeof n == `string` ? n : ``;
}

// ── FunctionDeclaration · Helper_640_T5
export function Helper_640_T5(e) {
  return (e || []).filter(e => !e.already_imported && !e.deleted);
}

// ── FunctionDeclaration · Helper_641_E5
export function Helper_641_E5(e, t) {
  let n = Helper_640_T5(t);
  if (n.length > 0 && n.every(t => e.has(t.id))) return new Set();
  let r = new Set(e);
  for (let e of n) r.add(e.id);
  return r;
}

// ── FunctionDeclaration · Helper_642_e7
export function Helper_642_e7(e, t = Date.now()) {
  if (!Number.isFinite(e)) return ``;
  let n = Math.max(0, t - e),
    r = Math.floor(n / 6e4);
  if (r < 1) return `刚刚`;
  if (r < 60) return `${r} 分钟前`;
  let i = Math.floor(r / 60);
  if (i < 24) return `${i} 小时前`;
  let a = Math.floor(i / 24);
  if (a < 30) return `${a} 天前`;
  let o = Math.floor(a / 30);
  return o < 12 ? `${o} 个月前` : `${Math.floor(o / 12)} 年前`;
}

// ── FunctionDeclaration · Helper_643_t7
export function Helper_643_t7(e) {
  if (!Number.isFinite(e)) return ``;
  let t = new Date(e),
    n = e => String(e).padStart(2, `0`);
  return `${t.getFullYear()}-${n(t.getMonth() + 1)}-${n(t.getDate())} ${n(t.getHours())}:${n(t.getMinutes())}`;
}

// ── VariableDeclaration · Util_646_i7
export var Util_646_i7 = {
  status: `loading`,
  sessions: [],
  truncated: !1,
  error: ``
};

// ── VariableDeclaration · Util_653_u7, Util_653_d7, Util_653_f7
export var Util_653_u7 = {
    container: {
      maxWidth: 620
    },
    title: {
      fontSize: 16,
      fontWeight: 650,
      color: DESIGN_TOKENS.ink,
      marginBottom: 4
    },
    desc: {
      fontSize: 12.5,
      color: DESIGN_TOKENS.ink_muted_48,
      lineHeight: 1.6,
      marginBottom: 16
    },
    card: {
      display: `flex`,
      alignItems: `center`,
      gap: 12,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 10,
      padding: 12,
      marginBottom: 10,
      background: DESIGN_TOKENS.surface_pearl
    },
    icon: {
      width: 32,
      height: 32,
      borderRadius: 9,
      display: `grid`,
      placeItems: `center`,
      flex: `none`
    },
    card_main: {
      flex: 1,
      minWidth: 0
    },
    card_title: {
      fontSize: 13,
      fontWeight: 650,
      color: DESIGN_TOKENS.ink
    },
    card_path: {
      fontSize: 11.5,
      color: DESIGN_TOKENS.ink_muted_48,
      marginTop: 2,
      fontFamily: `'SF Mono', ui-monospace, monospace`
    },
    card_note: {
      fontSize: 11.5,
      color: DESIGN_TOKENS.faint,
      marginTop: 3
    },
    card_btn: {
      height: 30,
      fontSize: 12.5,
      flex: `none`
    },
    footnote: {
      marginTop: 10,
      fontSize: 11.5,
      color: DESIGN_TOKENS.faint,
      lineHeight: 1.6
    }
  },
  Util_653_d7 = /^[a-z0-9][a-z0-9._-]{0,63}$/,
  Util_653_f7 = new Set([`con`, `prn`, `aux`, `nul`, `com1`, `com2`, `com3`, `com4`, `com5`, `com6`, `com7`, `com8`, `com9`, `lpt1`, `lpt2`, `lpt3`, `lpt4`, `lpt5`, `lpt6`, `lpt7`, `lpt8`, `lpt9`]);

// ── FunctionDeclaration · Helper_654_p7
export function Helper_654_p7(e) {
  return Util_653_d7.test(e) && !e.endsWith(`.`) && !Util_653_f7.has(e);
}

// ── VariableDeclaration · Util_655_m7
export var Util_655_m7 = [`low`, `medium`, `high`, `xhigh`, `max`];

// ── FunctionDeclaration · WithMainModel_
export function WithMainModel_({
  main_model: e,
  fallback_model: t,
  catalog: n
}) {
  return typeof e == `string` && e.trim() !== `` ? e.trim() : t.trim() === `` ? n[0] ?? `` : t.trim();
}

// ── VariableDeclaration · CompanionGoldRgb
export var CompanionGoldRgb = `
.sessionDae-cp-root { position: relative; user-select: none; -webkit-user-select: none; }
.sessionDae-cp-glow { position: absolute; pointer-events: none; }
.sessionDae-cp-star { position: absolute; overflow: visible; pointer-events: none; animation: sessionDae-cp-twinkle 3s ease-in-out infinite; }
.sessionDae-cp-shadow { position: absolute; pointer-events: none; filter: blur(3px); }
.sessionDae-cp-jump { position: absolute; transform-origin: 50% 100%; }
.sessionDae-cp-jump.is-jumping { animation: sessionDae-cp-jump 0.5s cubic-bezier(0.3, 0.7, 0.4, 1); }
.sessionDae-cp-hover { width: 100%; height: 100%; transform-origin: 50% 100%; transition: transform 0.25s ease; cursor: pointer; }
.sessionDae-cp-hover:hover { transform: scale(1.03) rotate(-1.5deg); }
.sessionDae-cp-breathe { position: relative; width: 100%; height: 100%; transform-origin: 50% 100%; animation: sessionDae-cp-breathe 4s ease-in-out infinite; }
.sessionDae-cp-stage { position: absolute; left: 50%; bottom: 0; transform-origin: 50% 100%; }
.sessionDae-cp-body { position: absolute; inset: 0; width: 100%; height: 100%; display: block; pointer-events: none; -webkit-user-drag: none; }
.sessionDae-cp-arm { position: absolute; display: block; height: auto; pointer-events: none; -webkit-user-drag: none; }
.sessionDae-cp-bubble {
  position: absolute; left: 50%; transform: translateX(-50%); width: max-content;
  background: var(--sessionDae-companion-bubble); color: var(--sessionDae-ink);
  box-shadow: 0 6px 18px rgba(var(--sessionDae-companion-gold-rgb), 0.22);
  display: flex; align-items: center; justify-content: center; text-align: center;
  overflow-wrap: anywhere;
  animation: sessionDae-cp-bubble-in 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
}
.sessionDae-cp-bubble-text { animation: sessionDae-cp-text-in 0.18s ease; }
.sessionDae-cp-tail { position: absolute; display: block; }
@keyframes sessionDae-cp-breathe { 0%, 100% { transform: scaleY(1); } 50% { transform: scaleY(1.015); } }
@keyframes sessionDae-cp-twinkle { 0%, 100% { opacity: 1; } 50% { opacity: 0.55; } }
@keyframes sessionDae-cp-jump {
  0% { transform: translateY(0) scale(1, 1); }
  30% { transform: translateY(-7%) scale(1.02, 0.98); }
  60% { transform: translateY(0) scale(0.98, 1.03); }
  100% { transform: translateY(0) scale(1, 1); }
}
@keyframes sessionDae-cp-bubble-in { from { opacity: 0; transform: translate(-50%, 6px); } to { opacity: 1; transform: translate(-50%, 0); } }
@keyframes sessionDae-cp-text-in { from { opacity: 0.35; } to { opacity: 1; } }
@media (prefers-reduced-motion: reduce) {
  .sessionDae-cp-star, .sessionDae-cp-breathe, .sessionDae-cp-bubble, .sessionDae-cp-bubble-text, .sessionDae-cp-jump.is-jumping { animation: none !important; }
  .sessionDae-cp-hover, .sessionDae-cp-hover:hover { transform: none !important; transition: none !important; }
}
`;

// ── FunctionDeclaration · Helper_671_9
export function Helper_671_9(e) {
  return `node ${e.slice(0, 8)}`;
}

// ── FunctionDeclaration · Helper_672_v9
export function Helper_672_v9(e) {
  if (!e) return null;
  let t = e.getBoundingClientRect();
  return {
    left: t.left,
    width: t.width,
    top: t.top,
    bottom: t.bottom
  };
}

// ── FunctionDeclaration · Helper_677_w9
export function Helper_677_w9(e, t, n, r) {
  let i = e.filter(e => e !== t),
    a = i.indexOf(n);
  if (a < 0) return [...i, t];
  let o = r === `before` ? a : a + 1;
  return [...i.slice(0, o), t, ...i.slice(o)];
}

// ── VariableDeclaration · Util_683_dS, Util_683_fS
export var Util_683_dS = 232,
  Util_683_fS = 520;

// ── 跨模块可变绑定的 setter（ESM 导出是实时绑定：其它模块通过 setter 赋值，读取导入的绑定即可看到新值）。
export function Set_Util_455_ey(value) { Util_455_ey = value; return value; }
export function Set_Util_455_ty(value) { Util_455_ty = value; return value; }
export function Set_Util_462_fy(value) { Util_462_fy = value; return value; }
export function Set_Util_467_vy(value) { Util_467_vy = value; return value; }
export function Set_Util_490_x2(value) { Util_490_x2 = value; return value; }
export function Set_Util_535_3(value) { Util_535_3 = value; return value; }
export function Set_Util_535_v3(value) { Util_535_v3 = value; return value; }


// ── 共用样式常量（PurpleRgb_J / OverlayRgb_pQ / ThinkingDotStyle_ / 更新横幅计时）——由 shared/part-2.ts 导出
// ── VariableDeclaration · PurpleRgb_J, UpdateAppliedHideDelayMs_, UpdateBannerPollMs_
export var PurpleRgb_J = {
    container: {
      position: `relative`,
      background: DESIGN_TOKENS.canvas_parchment,
      borderRight: `1px solid ${DESIGN_TOKENS.hairline}`,
      display: `flex`,
      flexDirection: `column`,
      height: `100%`
    },
    header: {
      padding: `10px 10px 10px 16px`,
      display: `flex`,
      alignItems: `center`,
      justifyContent: `space-between`,
      gap: 8
    },
    title: {
      fontSize: 13,
      fontWeight: 650,
      letterSpacing: `-0.01em`,
      color: DESIGN_TOKENS.ink
    },
    list: {
      flex: 1,
      overflowY: `auto`,
      padding: `4px 8px 8px`,
      display: `flex`,
      flexDirection: `column`,
      gap: 2
    },
    section: {
      display: `flex`,
      flexDirection: `column`
    },
    section_header: {
      display: `flex`,
      alignItems: `center`,
      justifyContent: `space-between`,
      fontSize: 11.5,
      fontWeight: 650,
      color: DESIGN_TOKENS.ink_muted_48,
      textTransform: `uppercase`,
      letterSpacing: `0.02em`,
      padding: `0 8px`,
      height: 30,
      cursor: `pointer`,
      borderRadius: 7,
      userSelect: `none`
    },
    section_left: {
      display: `flex`,
      alignItems: `center`,
      gap: 7
    },
    section_badge: {
      fontSize: 10.5,
      fontWeight: 650,
      padding: `1px 7px`,
      borderRadius: 9999,
      background: `rgba(var(--sessionDae-scrim-rgb), 0.06)`,
      color: DESIGN_TOKENS.faint,
      lineHeight: `16px`,
      minWidth: 20,
      textAlign: `center`,
      fontVariantNumeric: `tabular-nums`
    },
    section_body: {
      display: `flex`,
      flexDirection: `column`,
      gap: 2,
      paddingTop: 2
    },
    section_body_collapsed: {
      display: `none`
    },
    card: {
      padding: `9px 10px`,
      background: `transparent`,
      border: `1px solid transparent`,
      borderRadius: 10,
      cursor: `pointer`,
      overflow: `hidden`
    },
    card_active: {
      background: DESIGN_TOKENS.tint,
      borderColor: DESIGN_TOKENS.tint_border,
      borderLeft: `1px solid ${DESIGN_TOKENS.primary}`,
      boxShadow: `none`
    },
    card_history: {
      opacity: .55
    },
    energy_chip: {
      padding: `0 5px`,
      borderRadius: 4,
      border: `1px solid ${DESIGN_TOKENS.tint_border}`,
      background: DESIGN_TOKENS.tint,
      color: DESIGN_TOKENS.info,
      fontSize: 10,
      lineHeight: `15px`,
      letterSpacing: `0.02em`,
      flexShrink: 0
    },
    card_header: {
      display: `flex`,
      justifyContent: `space-between`,
      alignItems: `center`,
      marginBottom: 4,
      gap: 4
    },
    card_title: {
      display: `flex`,
      alignItems: `center`,
      overflow: `hidden`,
      minWidth: 0
    },
    card_name: {
      color: DESIGN_TOKENS.ink,
      fontSize: 12.8,
      fontWeight: 600,
      letterSpacing: `-0.005em`,
      whiteSpace: `nowrap`,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      cursor: `default`
    },
    card_name_input: {
      color: DESIGN_TOKENS.ink,
      fontSize: 12.8,
      fontWeight: 600,
      background: DESIGN_TOKENS.surface_tile,
      border: `1px solid ${DESIGN_TOKENS.primary}`,
      borderRadius: 7,
      padding: `2px 6px`,
      margin: `-2px 0`,
      minWidth: 0,
      flexShrink: 1,
      outline: `none`,
      fontFamily: `inherit`
    },
    card_actions: {
      display: `flex`,
      gap: 2,
      flexShrink: 0
    },
    card_workspace: {
      color: DESIGN_TOKENS.faint,
      fontSize: 10.8,
      marginTop: 2,
      fontFamily: `'SF Mono', ui-monospace, monospace`,
      whiteSpace: `nowrap`,
      overflow: `hidden`,
      textOverflow: `ellipsis`
    },
    card_meta: {
      display: `flex`,
      gap: 7,
      marginTop: 5,
      fontSize: 10.8,
      color: DESIGN_TOKENS.faint,
      overflow: `hidden`,
      whiteSpace: `nowrap`,
      fontVariantNumeric: `tabular-nums`
    },
    card_model: {
      whiteSpace: `nowrap`,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      maxWidth: `52%`
    },
    auq_wait_pill: {
      display: `inline-flex`,
      alignItems: `center`,
      gap: 5,
      flexShrink: 0,
      height: 17,
      padding: `0 7px 0 6px`,
      borderRadius: 999,
      background: Helper_368_ug(DESIGN_TOKENS.led_warning, .1),
      border: `1px solid ${Helper_368_ug(DESIGN_TOKENS.led_warning, .42)}`,
      color: DESIGN_TOKENS.warning,
      fontSize: 10,
      fontWeight: 600,
      lineHeight: `16px`,
      whiteSpace: `nowrap`
    },
    footer: {
      padding: 12,
      borderTop: `1px solid ${DESIGN_TOKENS.hairline}`,
      display: `flex`,
      flexDirection: `column`,
      gap: 8
    },
    new_btn: {
      width: `100%`,
      height: 34,
      borderRadius: 7,
      fontSize: 13,
      fontWeight: 600,
      gap: 6,
      display: `inline-flex`,
      alignItems: `center`,
      justifyContent: `center`,
      cursor: `pointer`
    },
    new_project_btn: {
      width: `100%`,
      height: 34,
      borderRadius: 7,
      fontSize: 13,
      fontWeight: 550,
      gap: 6,
      display: `inline-flex`,
      alignItems: `center`,
      justifyContent: `center`,
      cursor: `pointer`
    },
    new_btn_mobile: {
      minHeight: 44
    },
    command_card: {
      width: `100%`,
      background: DESIGN_TOKENS.surface_pearl,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 10,
      padding: 8,
      display: `flex`,
      flexDirection: `column`,
      gap: 6
    },
    command_utils: {
      display: `flex`,
      gap: 4
    },
    command_util_btn: {
      flex: 1,
      minWidth: 0,
      height: 28,
      padding: `0 4px`,
      borderRadius: 7,
      fontSize: 12,
      fontWeight: 550,
      gap: 5,
      display: `inline-flex`,
      alignItems: `center`,
      justifyContent: `center`,
      cursor: `pointer`
    },
    drag_handle: {
      position: `absolute`,
      top: 0,
      right: -3,
      width: 6,
      height: `100%`,
      cursor: `col-resize`,
      zIndex: 10
    },
    refresh_btn: {
      display: `inline-grid`,
      placeItems: `center`,
      width: 22,
      height: 22,
      background: `transparent`,
      border: `none`,
      borderRadius: 6,
      color: DESIGN_TOKENS.ink_muted_48,
      cursor: `pointer`,
      padding: 0,
      lineHeight: 1
    },
    agent_card_wrapper: {
      display: `flex`,
      flexDirection: `column`
    },
    drop_line: {
      height: 2,
      background: DESIGN_TOKENS.purple,
      margin: `1px 0`,
      borderRadius: 1
    },
    agent_card: {
      padding: `8px 12px`,
      background: DESIGN_TOKENS.surface_pearl,
      border: `1px solid ${DESIGN_TOKENS.divider_soft}`,
      borderRadius: 10,
      cursor: `pointer`,
      borderLeft: `1px solid ${DESIGN_TOKENS.purple}`
    },
    agent_card_header: {
      display: `flex`,
      alignItems: `center`,
      justifyContent: `space-between`,
      gap: 4
    },
    agent_preview_btn: {
      flex: `0 0 auto`,
      padding: `2px 8px`,
      background: `rgba(var(--sessionDae-purple-rgb), 0.08)`,
      border: `1px solid rgba(var(--sessionDae-purple-rgb), 0.25)`,
      borderRadius: 5,
      color: DESIGN_TOKENS.purple,
      fontSize: 11,
      lineHeight: 1.4,
      cursor: `pointer`,
      display: `inline-flex`,
      alignItems: `center`,
      justifyContent: `center`,
      whiteSpace: `nowrap`
    },
    agent_name: {
      fontSize: 13,
      fontWeight: 500,
      color: DESIGN_TOKENS.ink,
      minWidth: 0,
      flex: `1 1 auto`,
      whiteSpace: `nowrap`,
      overflow: `hidden`,
      textOverflow: `ellipsis`
    },
    agent_desc: {
      fontSize: 10,
      color: DESIGN_TOKENS.ink_muted_48,
      marginTop: 2,
      whiteSpace: `nowrap`,
      overflow: `hidden`,
      textOverflow: `ellipsis`
    },
    agent_model: {
      fontSize: 10,
      color: DESIGN_TOKENS.purple,
      marginTop: 2
    },
    agent_tag: {
      display: `inline-flex`,
      alignItems: `center`,
      justifyContent: `center`,
      width: 14,
      height: 14,
      fontSize: 9,
      fontWeight: 700,
      lineHeight: 1,
      borderRadius: 3,
      background: `rgba(var(--sessionDae-purple-rgb), 0.15)`,
      color: DESIGN_TOKENS.purple,
      border: `1px solid rgba(var(--sessionDae-purple-rgb), 0.35)`,
      marginLeft: 6,
      flexShrink: 0,
      cursor: `default`,
      userSelect: `none`
    },
    agent_error: {
      padding: `10px 12px`,
      fontSize: 13,
      color: DESIGN_TOKENS.error,
      background: `rgba(var(--sessionDae-error-rgb), 0.08)`,
      borderRadius: 8,
      display: `flex`,
      flexDirection: `column`,
      gap: 8,
      alignItems: `flex-start`
    },
    agent_retry_btn: {
      padding: `4px 10px`,
      fontSize: 12,
      background: DESIGN_TOKENS.error,
      color: DESIGN_TOKENS.on_primary,
      border: `none`,
      borderRadius: 6,
      cursor: `pointer`
    }
  },
  UpdateAppliedHideDelayMs_ = 5e3,
  UpdateBannerPollMs_ = 1e3;

// ── VariableDeclaration · ThinkingDotStyle_
export var ThinkingDotStyle_ = `
  @keyframes AssistantThinkingBreath_ { 0%,100% { opacity: .35; transform: scale(.85); } 50% { opacity: 1; transform: scale(1); } }
  .AssistantThinkingDot_ { animation: AssistantThinkingBreath_ 1.2s ease-in-out infinite; }
  @media (prefers-reduced-motion: reduce) { .AssistantThinkingDot_ { animation: none; opacity: 1; transform: none; } }
`;

export var OverlayRgb_pQ = {
    overlay: {
      position: `fixed`,
      inset: 0,
      background: `rgba(var(--sessionDae-overlay-rgb), 0.5)`,
      display: `flex`,
      alignItems: `center`,
      justifyContent: `center`,
      zIndex: 9e3
    },
    overlay_mobile: {
      position: `fixed`,
      inset: 0,
      background: `rgba(var(--sessionDae-overlay-rgb), 0.5)`,
      display: `flex`,
      flexDirection: `column`,
      zIndex: 9e3
    },
    card: {
      background: DESIGN_TOKENS.surface_pearl,
      color: DESIGN_TOKENS.ink,
      borderRadius: 14,
      padding: 24,
      width: `90%`,
      maxWidth: 640,
      maxHeight: `85vh`,
      overflowY: `auto`,
      boxShadow: `0 16px 40px rgba(var(--sessionDae-overlay-rgb), 0.28)`,
      border: `1px solid ${DESIGN_TOKENS.hairline}`
    },
    card_mobile: {
      background: DESIGN_TOKENS.surface_pearl,
      color: DESIGN_TOKENS.ink,
      borderRadius: 0,
      padding: 16,
      width: `100%`,
      maxWidth: `100%`,
      height: `100%`,
      maxHeight: `100%`,
      overflowY: `auto`,
      boxSizing: `border-box`
    },
    title: {
      margin: 0,
      fontSize: 16,
      fontWeight: 650,
      letterSpacing: `-0.01em`,
      marginBottom: 8,
      display: `flex`,
      alignItems: `center`,
      gap: 8,
      color: DESIGN_TOKENS.ink
    },
    hint: {
      margin: 0,
      fontSize: 13,
      color: DESIGN_TOKENS.ink_muted_48,
      marginBottom: 16
    },
    textarea: {
      width: `100%`,
      background: DESIGN_TOKENS.surface_tile,
      color: DESIGN_TOKENS.ink,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 8,
      padding: 10,
      fontSize: 13,
      fontFamily: `inherit`,
      resize: `vertical`,
      boxSizing: `border-box`
    },
    section_label: {
      display: `block`,
      fontSize: 12,
      color: DESIGN_TOKENS.ink_muted_48,
      marginTop: 12,
      marginBottom: 4
    },
    scrollback_textarea: {
      width: `100%`,
      background: DESIGN_TOKENS.surface_tile,
      color: DESIGN_TOKENS.ink_muted_48,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 8,
      padding: 10,
      fontSize: 12,
      fontFamily: `monospace`,
      resize: `vertical`,
      boxSizing: `border-box`
    },
    scrollback_error: {
      fontSize: 12,
      color: DESIGN_TOKENS.warning,
      padding: 10,
      background: `rgba(var(--sessionDae-warning-rgb), 0.1)`,
      borderRadius: 8,
      border: `1px solid rgba(var(--sessionDae-warning-rgb), 0.3)`
    },
    scrollback_loading: {
      fontSize: 12,
      color: DESIGN_TOKENS.ink_muted_48,
      padding: 10
    },
    btn_row: {
      display: `flex`,
      gap: 8,
      justifyContent: `flex-end`,
      marginTop: 16
    },
    btn_primary: {
      height: 34,
      padding: `0 14px`,
      background: DESIGN_TOKENS.primary,
      border: `none`,
      borderRadius: 7,
      color: DESIGN_TOKENS.on_primary,
      fontSize: 13,
      fontWeight: 600,
      cursor: `pointer`
    },
    btn_secondary: {
      height: 34,
      padding: `0 12px`,
      background: `transparent`,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 7,
      color: DESIGN_TOKENS.ink,
      fontSize: 13,
      fontWeight: 550,
      cursor: `pointer`
    },
    title_input: {
      width: `100%`,
      background: DESIGN_TOKENS.surface_tile,
      color: DESIGN_TOKENS.ink,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 8,
      padding: 10,
      fontSize: 13,
      fontFamily: `inherit`,
      boxSizing: `border-box`
    },
    body_textarea: {
      width: `100%`,
      background: DESIGN_TOKENS.surface_tile,
      color: DESIGN_TOKENS.ink,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 8,
      padding: 10,
      fontSize: 12,
      fontFamily: `monospace`,
      resize: `vertical`,
      boxSizing: `border-box`
    },
    solution_box: {
      padding: 10,
      background: `rgba(var(--sessionDae-primary-rgb), 0.1)`,
      border: `1px solid rgba(var(--sessionDae-primary-rgb), 0.3)`,
      borderRadius: 8,
      fontSize: 12,
      color: DESIGN_TOKENS.ink
    },
    spinner_row: {
      display: `flex`,
      alignItems: `center`,
      gap: 12,
      padding: `24px 0`
    },
    spinner: {
      width: 18,
      height: 18,
      border: `2px solid ${DESIGN_TOKENS.hairline}`,
      borderTopColor: DESIGN_TOKENS.primary,
      borderRadius: `50%`,
      animation: `sessionDae-spin 0.8s linear infinite`
    },
    spinner_text: {
      fontSize: 14,
      color: DESIGN_TOKENS.ink_muted_48
    }
  };

