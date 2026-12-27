// sessionDae/client/src/modules/transcript/part-1.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：transcript — 对话渲染：气泡/终端双模式、结构化事件折叠、Markdown/代码/公式、工具调用卡片、最小地图与运行统计。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as jsxRuntime from "react/jsx-runtime";
import { Helper_179_bo, Helper_184_To, MinimapActiveView } from "../composer/part-1.ts";
import { Helper_781_gE, Helper_783_vE, Helper_785_bE, Helper_787_SE } from "../composer/part-2.ts";
import { Helper_828_TO } from "../dialogs/part-1.ts";
import { CssVarRef_, Helper_187_ts, Helper_188_ns, Helper_189_rs, Helper_192_os, Helper_194_cs, Util_177_o, Util_186_es } from "../shared/part-1.ts";
import { Helper_462_py, Util_462_cy, Util_462_dy, Util_462_ly, Util_467_vy } from "../shared/part-2.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { Helper_723_Z, Helper_776_dE, Helper_778_pE, Helper_788_CE, Helper_789_wE, Helper_792_rD, Helper_796_mD, Helper_797_hD, Helper_799_D, Helper_801_yD, Helper_807_TD, Helper_808_ED, Helper_809_eO, Helper_813_aO, Helper_814_oO, Helper_817_pO, Helper_822_yO, Helper_823_bO, Helper_824_xO, Helper_825_SO, Helper_826_CO, Helper_829_EO, Helper_831_tk, Helper_832_nk, Helper_833_rk, Helper_834_ik, Helper_836_ok, Helper_837_sk, Input_4, Util_795_dD, Util_795_uD, Util_811_nO } from "../shared/part-3.ts";
import { CreateStore_ } from "../store/part-1.ts";

// ── FunctionDeclaration · Helper_174_mo
export function Helper_174_mo(e) {
  return Helper_175_ho(e) !== null;
}

// ── FunctionDeclaration · Helper_175_ho
export function Helper_175_ho(e) {
  if (e.type !== `assistant_message`) return null;
  let t = e.message_id;
  return typeof t != `string` || t.length === 0 || typeof e.content != `object` || e.content === null ? null : t;
}

// ── FunctionDeclaration · Helper_176_go
export function Helper_176_go(e, t) {
  return Util_177_o.value++, e.findIndex(e => e.type === `assistant_message` && e.message_id === t && typeof e.content == `object` && e.content !== null);
}

// ── FunctionDeclaration · Helper_180_xo
export function Helper_180_xo(e) {
  let t = new Set(),
    n = [];
  for (let r of e) {
    if (!Helper_174_mo(r)) {
      if (t.has(r.id)) continue;
      t.add(r.id);
    }
    n = Helper_179_bo(n, r);
  }
  return n;
}

// ── FunctionDeclaration · Helper_183_wo
function Helper_183_wo(e, t, n, r) {
  let i = new Map(),
    a = new Map();
  e.forEach((e, t) => {
    if (i.has(e.id) || i.set(e.id, t), r) {
      let n = Helper_175_ho(e);
      n !== null && !a.has(n) && a.set(n, t);
    }
  });
  let o = new Map(),
    s = new Map(),
    c = new Map(),
    l = new Map(),
    u = [],
    d = -1,
    f = 0,
    p = new Set(),
    m = e => {
      if (f++, d === -1) {
        u.push(e);
        return;
      }
      let t = s.get(d);
      t ? t.push(e) : s.set(d, [e]);
    },
    h = e => {
      d === -1 && u.length > 0 && (o.set(e, u), u = []), d = e;
    };
  for (let o of t) {
    let t = r ? Helper_175_ho(o) : null;
    if (t !== null) {
      let n = a.get(t);
      if (n !== void 0) {
        let t = c.get(n) ?? e[n],
          r = Helper_184_To(t, o);
        r !== t && c.set(n, r), h(n);
        continue;
      }
      let r = l.get(t);
      if (r) {
        r.rec = Helper_184_To(r.rec, o);
        continue;
      }
      let i = {
        rec: o
      };
      l.set(t, i), m(i);
      continue;
    }
    if (p.has(o.id)) continue;
    p.add(o.id);
    let s = i.get(o.id);
    s === void 0 ? n.has(o.id) || m({
      rec: o
    }) : h(s);
  }
  if (f === 0 && c.size === 0) return e;
  let g = [];
  for (let t = 0; t < e.length; t++) {
    for (let e of o.get(t) ?? []) g.push(e.rec);
    g.push(c.get(t) ?? e[t]);
    for (let e of s.get(t) ?? []) g.push(e.rec);
  }
  for (let e of u) g.push(e.rec);
  return g;
}

// ── FunctionDeclaration · Helper_185_Eo
export function Helper_185_Eo(e, t, n) {
  return Helper_183_wo(e, t, n, !0);
}

// ── FunctionDeclaration · Helper_190_is
function Helper_190_is(e) {
  if (e.type !== `assistant_message`) return;
  let t = e.content.model;
  return typeof t == `string` && t !== `` ? t : void 0;
}

// ── FunctionDeclaration · Helper_195_ls
function Helper_195_ls(e, t, n) {
  if (t.type === `task_notification`) {
    let n = t.content.task_id;
    if (typeof n != `string` || n === `` || !function (e) {
      return e.content.task_kind === `agent` || (typeof e.content.description == `string` ? e.content.description.trim() : ``).startsWith(`Agent "`);
    }(t)) return e;
    let r = e.entries.get(n),
      i = Helper_189_rs(t);
    return i == null ? (r != null && r.status === `running` && e.entries.set(n, {
      ...r,
      last_time: Math.max(r.last_time, t.time)
    }), e) : r == null ? (e.entries.set(n, {
      agent_id: n,
      agent_type: ``,
      depth: 1,
      description: ``,
      status: i,
      ...(t.content.usage == null ? {} : {
        usage: t.content.usage
      }),
      last_time: t.time
    }), e) : ((r.status === `running` ? t.time >= r.last_time : t.time > r.last_time) && e.entries.set(n, {
      ...r,
      status: i,
      ...(t.content.usage == null ? {} : {
        usage: function (e, t) {
          return e == null ? t : {
            ...e,
            ...t
          };
        }(r.usage, t.content.usage)
      }),
      last_time: Math.max(r.last_time, t.time)
    }), e);
  }
  if (t.agent_id == null || t.agent_id != null && t.content.task_id != null && t.content.task_id !== t.agent_id) return e;
  let r = e.entries.get(t.agent_id);
  if (r == null) {
    if (t.type === `task_started`) return Helper_188_ns(t) && e.entries.set(t.agent_id, Helper_194_cs(e, t, {
      status: `running`,
      description: t.content.description ?? ``,
      agent_type: t.agent_type ?? ``
    })), e;
    if (t.type === `task_end`) return Helper_188_ns(t) && e.entries.set(t.agent_id, Helper_194_cs(e, t, {
      status: Helper_192_os(t),
      description: t.content.description ?? ``,
      agent_type: t.agent_type ?? ``,
      usage: t.content.usage
    })), e;
    let n = Helper_190_is(t);
    return e.entries.set(t.agent_id, Helper_194_cs(e, t, {
      status: `running`,
      description: ``,
      agent_type: ``,
      ...(n == null ? {} : {
        model: n
      })
    })), e;
  }
  if (t.type === `task_started`) {
    if (!Helper_188_ns(t)) return e;
    let i = r;
    if (i.description === `` && t.content.description != null && t.content.description !== `` && (i = {
      ...i,
      description: t.content.description
    }), i.agent_type === `` && t.agent_type != null && t.agent_type !== `` && (i = {
      ...i,
      agent_type: t.agent_type
    }), r.status === `running`) return e.entries.set(t.agent_id, {
      ...i,
      last_time: Math.max(r.last_time, t.time)
    }), e;
    if (Util_186_es.has(n) && t.time > r.last_time) {
      let {
        usage: n,
        model: a,
        ...o
      } = i;
      return e.entries.set(t.agent_id, {
        ...o,
        status: `running`,
        last_time: Math.max(r.last_time, t.time)
      }), e;
    }
    return i !== r && e.entries.set(t.agent_id, i), e;
  }
  if (t.type === `task_end`) return Helper_188_ns(t) ? r.status === `running` ? (t.time >= r.last_time && e.entries.set(t.agent_id, {
    ...r,
    status: Helper_192_os(t),
    ...(t.content.usage == null ? {} : {
      usage: t.content.usage
    }),
    last_time: Math.max(r.last_time, t.time)
  }), e) : (t.time > r.last_time && e.entries.set(t.agent_id, {
    ...r,
    status: Helper_192_os(t),
    ...(t.content.usage == null ? {} : {
      usage: t.content.usage
    }),
    last_time: Math.max(r.last_time, t.time)
  }), e) : e;
  if (function (e) {
    switch (e.type) {
      case `task_progress`:
      case `user_message`:
      case `assistant_message`:
      case `tool_call`:
      case `tool_result`:
        return !0;
      default:
        return !1;
    }
  }(t)) {
    let i = r,
      a = Helper_190_is(t);
    if (i.model == null && a != null && (i = {
      ...i,
      model: a
    }), r.status === `running`) return a != null && Util_186_es.has(n) && t.time > r.last_time && (i = {
      ...i,
      model: a
    }), t.type === `task_progress` && Helper_188_ns(t) && Util_186_es.has(n) && t.time > r.last_time && t.content.usage != null && (i = {
      ...i,
      usage: t.content.usage
    }), e.entries.set(t.agent_id, {
      ...i,
      last_time: Math.max(r.last_time, t.time)
    }), e;
    if (Util_186_es.has(n) && t.time > r.last_time) {
      let {
        usage: n,
        model: o,
        ...s
      } = i;
      return e.entries.set(t.agent_id, {
        ...s,
        ...(a == null ? {} : {
          model: a
        }),
        status: `running`,
        last_time: Math.max(r.last_time, t.time)
      }), e;
    }
    return i !== r && e.entries.set(t.agent_id, i), e;
  }
  return r.status === `running` && e.entries.set(t.agent_id, {
    ...r,
    last_time: Math.max(r.last_time, t.time)
  }), e;
}

// ── FunctionDeclaration · Helper_210_ec
export function Helper_210_ec(e) {
  let t = new Map();
  for (let n = 0; n < e.length; n++) {
    let r = e[n];
    Helper_174_mo(r) && !t.has(r.message_id) && t.set(r.message_id, n);
  }
  return t;
}

// ── FunctionDeclaration · Helper_212_nc
export function Helper_212_nc(e, t, n) {
  let r = {
    entries: new Map((e ?? Helper_187_ts()).entries)
  };
  for (let e of t) Helper_195_ls(r, e, n);
  return r;
}

// ── VariableDeclaration · Transcript_361_fh, useUpdateStore, useServerHelloStore, THEME_IDS, Transcript_361_gh, Transcript_361_h, Transcript_361_vh, Transcript_361_yh, …
export var Transcript_361_fh = 36e5,
  useUpdateStore = CreateStore_((e, t) => ({
    state: `hidden`,
    version: null,
    current_version: null,
    download_received: 0,
    download_total: 0,
    countdown_remaining: 0,
    defer_count: 0,
    staged_at: null,
    scanner_disabled: !1,
    reject_reason: null,
    reject_seq: 0,
    suppress_block_until: null,
    last_server_version: null,
    applied_at: null,
    ApplyServerHello(n) {
      let r = t().last_server_version;
      r == null ? e({
        last_server_version: n
      }) : r !== n && e({
        state: `applied`,
        last_server_version: n,
        version: n,
        current_version: r,
        applied_at: Date.now()
      });
    },
    ApplyDownloading({
      version: t,
      current_version: n
    }) {
      e(() => ({
        state: `downloading`,
        version: t,
        current_version: n,
        countdown_remaining: 0,
        defer_count: 0,
        reject_reason: null,
        staged_at: null,
        download_received: 0,
        download_total: 0
      }));
    },
    ApplyDownloadProgress({
      version: n,
      received: r,
      total: i
    }) {
      let a = t();
      a.state === `downloading` && (a.version && n && a.version !== n || e({
        download_received: typeof r == `number` ? r : 0,
        download_total: typeof i == `number` ? i : 0
      }));
    },
    ApplyStaged({
      version: t,
      current_version: n,
      defer_count: r,
      staged_at: i
    }) {
      e(() => ({
        state: `available`,
        version: t,
        current_version: n,
        countdown_remaining: 0,
        defer_count: typeof r == `number` ? r : 0,
        staged_at: typeof i == `number` && i > 0 ? i : null,
        reject_reason: null,
        suppress_block_until: null
      }));
    },
    ApplyCountdown({
      version: t,
      seconds_remaining: n
    }) {
      e({
        state: `countdown`,
        version: t,
        countdown_remaining: n
      });
    },
    ApplyInstalling({
      version: t
    }) {
      e({
        state: `installing`,
        version: t
      });
    },
    ApplyCancelled({
      reason: t
    }) {
      typeof t == `string` && t.startsWith(`download-failed`) ? e({
        state: `hidden`,
        version: null,
        current_version: null,
        countdown_remaining: 0,
        defer_count: 0,
        staged_at: null,
        reject_reason: null,
        download_received: 0,
        download_total: 0
      }) : e(t === `gate-reactivated` ? e => ({
        state: e.version ? `available` : `hidden`,
        countdown_remaining: 0
      }) : (e => ({
        state: e.version ? `available` : `hidden`,
        countdown_remaining: 0,
        defer_count: t === `user-deferred` ? Math.min(3, e.defer_count + 1) : e.defer_count
      })));
    },
    ApplyApplied({
      from: t,
      to: n
    }) {
      e({
        state: `applied`,
        version: n,
        current_version: t,
        applied_at: Date.now()
      });
    },
    ApplyInstallRejected({
      reason: t
    }) {
      e(e => {
        let n = e.state,
          r = e.suppress_block_until;
        return e.state === `installing` && e.version && t !== `already-installing` ? n = `available` : e.state === `blocked_1h` && t === `no-active-gates` && (n = `available`, r = Date.now() + 3e4), {
          state: n,
          reject_reason: typeof t == `string` ? t : `unknown`,
          reject_seq: e.reject_seq + 1,
          suppress_block_until: r
        };
      });
    },
    ApplyScannerDisabled(t) {
      e({
        scanner_disabled: !0
      });
    },
    TickBlockedDerivation() {
      let n = t();
      n.suppress_block_until && Date.now() < n.suppress_block_until || n.state === `available` && n.version && n.staged_at && Date.now() - n.staged_at >= Transcript_361_fh && e({
        state: `blocked_1h`
      });
    },
    Defer() {},
    InstallNow(e) {},
    DismissApplied() {
      e(e => e.state === `applied` ? {
        state: `hidden`,
        applied_at: null
      } : {});
    }
  })),
  useServerHelloStore = CreateStore_((e, t) => ({
    initial_build_id: null,
    latest_build_id: null,
    banner_visible: !1,
    ApplyHello: n => {
      let r = typeof n == `string` && n.length > 0 ? n : null,
        {
          initial_build_id: i,
          latest_build_id: a,
          banner_visible: o
        } = t();
      if (i === null) {
        if (r === null) return;
        e({
          initial_build_id: r,
          latest_build_id: r
        });
      } else r !== null && r !== a && e({
        latest_build_id: r,
        banner_visible: !0
      });
    },
    DismissForSession: () => e({
      banner_visible: !1
    })
  })),
  THEME_IDS = [`blue`, `teal`, `warm`, `cryo`, `one-dark`],
  Transcript_361_gh = `blue`,
  Transcript_361_h = {
    primary: `#0969da`,
    primary_focus: `#0757ba`,
    primary_on_dark: `#0969da`,
    ink: `#1f2328`,
    ink_muted_48: `#59636e`,
    hairline: `#d8dee4`,
    divider_soft: `#e8ecf0`,
    canvas: `#f6f8fa`,
    canvas_parchment: `#eef1f5`,
    surface_pearl: `#ffffff`,
    surface_tile: `#f2f5f8`,
    surface_black: `#ffffff`,
    surface_chip: `#e7ebf0`,
    on_primary: `#ffffff`,
    on_dark: `#1f2328`,
    companion_gold: `#F6BE32`,
    companion_bubble: `#FFFFFF`,
    success: `#1a7f37`,
    warning: `#9a6700`,
    error: `#cf222e`,
    purple: `#8250df`,
    tint: `#e7f0fb`,
    tint_border: `#bfd6f2`,
    tool_bg: `#f7f9fb`,
    faint: `#5f6b7a`,
    info: `#0a7ea4`,
    idle: `#9a6700`,
    led_success: `#2da44e`,
    led_warning: `#bf8700`,
    led_idle: `#d4a72c`,
    led_info: `#0284c7`,
    avatar_ring: `#d0d7de`,
    badge_border: `#c9d1d9`,
    badge_icon: `#57606a`,
    scrim: `#000000`,
    overlay: `#000000`
  },
  Transcript_361_vh = {
    primary: `#0f766e`,
    primary_focus: `#0b5f58`,
    primary_on_dark: `#0f766e`,
    ink: `#17201f`,
    ink_muted_48: `#4f625e`,
    hairline: `#d9e2df`,
    divider_soft: `#e6edeb`,
    canvas: `#f3f6f6`,
    canvas_parchment: `#e9efee`,
    surface_pearl: `#ffffff`,
    surface_tile: `#f1f5f4`,
    surface_black: `#ffffff`,
    surface_chip: `#e8eeec`,
    on_primary: `#ffffff`,
    on_dark: `#17201f`,
    companion_gold: `#F6BE32`,
    companion_bubble: `#FFFFFF`,
    success: `#1a7f37`,
    warning: `#8a5f00`,
    error: `#cf222e`,
    purple: `#7048b8`,
    tint: `#e3f2ef`,
    tint_border: `#b7dcd6`,
    tool_bg: `#f5f9f8`,
    faint: `#5d6b67`,
    info: `#0e7490`,
    idle: `#8a5f00`,
    led_success: `#2da44e`,
    led_warning: `#bf8700`,
    led_idle: `#d4a72c`,
    led_info: `#0891b2`,
    avatar_ring: `#ccdad6`,
    badge_border: `#c4cfcc`,
    badge_icon: `#5a6663`,
    scrim: `#000000`,
    overlay: `#000000`
  },
  Transcript_361_yh = {
    primary: `#b45309`,
    primary_focus: `#92400e`,
    primary_on_dark: `#b45309`,
    ink: `#1d1b17`,
    ink_muted_48: `#645d52`,
    hairline: `#e4dfd4`,
    divider_soft: `#ece8df`,
    canvas: `#f6f4ef`,
    canvas_parchment: `#efece3`,
    surface_pearl: `#fffdf9`,
    surface_tile: `#f8f5ef`,
    surface_black: `#fffdf9`,
    surface_chip: `#efece4`,
    on_primary: `#fffaf2`,
    on_dark: `#1d1b17`,
    companion_gold: `#F6BE32`,
    companion_bubble: `#FFFFFF`,
    success: `#37702f`,
    warning: `#8a5f00`,
    error: `#b3392e`,
    purple: `#7c5aa8`,
    tint: `#f5e9da`,
    tint_border: `#e2cdb2`,
    tool_bg: `#f8f5ef`,
    faint: `#6b6459`,
    info: `#0e7490`,
    idle: `#8a5f00`,
    led_success: `#4c9a45`,
    led_warning: `#d97706`,
    led_idle: `#ca8a04`,
    led_info: `#0891b2`,
    avatar_ring: `#dcd5c7`,
    badge_border: `#d3ccbe`,
    badge_icon: `#6a6459`,
    scrim: `#000000`,
    overlay: `#000000`
  },
  Transcript_361_bh = {
    primary: `#4FE0D6`,
    primary_focus: `#7DF3EA`,
    primary_on_dark: `#4FE0D6`,
    ink: `#E4F0F2`,
    ink_muted_48: `#93A8B0`,
    hairline: `#1C2A31`,
    divider_soft: `#16222A`,
    canvas: `#06090C`,
    canvas_parchment: `#04070A`,
    surface_pearl: `#0B1116`,
    surface_tile: `#0F181E`,
    surface_black: `#0B1116`,
    surface_chip: `#132129`,
    on_primary: `#03211F`,
    on_dark: `#E4F0F2`,
    companion_gold: `#FFC94D`,
    companion_bubble: `#1B2730`,
    success: `#49D98D`,
    warning: `#F5B74C`,
    error: `#F26D6D`,
    purple: `#A99AF5`,
    tint: `#12292B`,
    tint_border: `#245157`,
    tool_bg: `#0D1419`,
    faint: `#6B7F87`,
    info: `#4CC3F0`,
    idle: `#D2A44C`,
    led_success: `#58E6A8`,
    led_warning: `#FFC66D`,
    led_idle: `#F0CB5E`,
    led_info: `#7AD9FF`,
    avatar_ring: `#24343C`,
    badge_border: `#2A3E47`,
    badge_icon: `#A9BDC4`,
    scrim: `#FFFFFF`,
    overlay: `#000000`
  },
  Transcript_361_oh = {
    primary: `#61afef`,
    primary_focus: `#7cc0f7`,
    primary_on_dark: `#61afef`,
    ink: `#abb2bf`,
    ink_muted_48: `#8b93a1`,
    hairline: `#3e4451`,
    divider_soft: `#323842`,
    canvas: `#282c34`,
    canvas_parchment: `#21252b`,
    surface_pearl: `#2c313c`,
    surface_tile: `#2c313c`,
    surface_black: `#282c34`,
    surface_chip: `#323842`,
    on_primary: `#16191f`,
    on_dark: `#abb2bf`,
    companion_gold: `#e5c07b`,
    companion_bubble: `#2c313c`,
    success: `#98c379`,
    warning: `#e5c07b`,
    error: `#e06c75`,
    purple: `#c678dd`,
    tint: `#323842`,
    tint_border: `#3e4451`,
    tool_bg: `#21252b`,
    faint: `#6b7382`,
    info: `#56b6c2`,
    idle: `#e5c07b`,
    led_success: `#98c379`,
    led_warning: `#e5c07b`,
    led_idle: `#d19a66`,
    led_info: `#61afef`,
    avatar_ring: `#3e4451`,
    badge_border: `#3e4451`,
    badge_icon: `#9da5b4`,
    scrim: `#000000`,
    overlay: `#000000`
  },
  Transcript_361_xh = {
    userFill: `#dbeafe`,
    userAccent: `#0969da`,
    assistantFill: `#ffffff`,
    thinkingDim: `#5f6b7a`,
    thinkingAccent: `#0969da`,
    toolCardBg: `#f6f8fa`,
    toolCardBorder: `#d8dee4`,
    codePanelBg: `#eff2f5`,
    diffAdd: `#1a7f37`,
    diffRemove: `#cf222e`,
    diffContext: `#5f6b7a`,
    error: `#cf222e`,
    system: `#5f6b7a`,
    timestamp: `#5f6b7a`,
    runningAccent: `#9a6700`,
    downloadAccent: `#1a7f37`,
    white: `#000000`,
    black: `#000000`,
    panelFill: `#ffffff`,
    userGradientFrom: `#4c8dff`,
    userGradientTo: `#0969da`,
    userText: `#f0f6ff`,
    compactDim: `#5f6b7a`
  },
  Transcript_361_Sh = {
    userFill: `#d9efeb`,
    userAccent: `#0f766e`,
    assistantFill: `#ffffff`,
    thinkingDim: `#5d6b67`,
    thinkingAccent: `#0f766e`,
    toolCardBg: `#f5f9f8`,
    toolCardBorder: `#d9e2df`,
    codePanelBg: `#edf4f2`,
    diffAdd: `#1a7f37`,
    diffRemove: `#cf222e`,
    diffContext: `#5d6b67`,
    error: `#cf222e`,
    system: `#5d6b67`,
    timestamp: `#5d6b67`,
    runningAccent: `#8a5f00`,
    downloadAccent: `#1a7f37`,
    white: `#000000`,
    black: `#000000`,
    panelFill: `#ffffff`,
    userGradientFrom: `#2aa79a`,
    userGradientTo: `#0f766e`,
    userText: `#f0f6ff`,
    compactDim: `#5d6b67`
  },
  Transcript_361_Ch = {
    userFill: `#f6e6d3`,
    userAccent: `#b45309`,
    assistantFill: `#fffdf9`,
    thinkingDim: `#6b6459`,
    thinkingAccent: `#b45309`,
    toolCardBg: `#f8f5ef`,
    toolCardBorder: `#e4dfd4`,
    codePanelBg: `#f2ede4`,
    diffAdd: `#37702f`,
    diffRemove: `#b3392e`,
    diffContext: `#6b6459`,
    error: `#b3392e`,
    system: `#6b6459`,
    timestamp: `#6b6459`,
    runningAccent: `#8a5f00`,
    downloadAccent: `#37702f`,
    white: `#000000`,
    black: `#000000`,
    panelFill: `#fffdf9`,
    userGradientFrom: `#d97706`,
    userGradientTo: `#b45309`,
    userText: `#fffaf2`,
    compactDim: `#6b6459`
  },
  Transcript_361_wh = {
    userFill: `#0F2A2C`,
    userAccent: `#4FE0D6`,
    assistantFill: `#0B1116`,
    thinkingDim: `#8FA6AD`,
    thinkingAccent: `#4FE0D6`,
    toolCardBg: `#0D1419`,
    toolCardBorder: `#1C2A31`,
    codePanelBg: `#050A0D`,
    diffAdd: `#49D98D`,
    diffRemove: `#F26D6D`,
    diffContext: `#8FA6AD`,
    error: `#F26D6D`,
    system: `#8FA6AD`,
    timestamp: `#8FA6AD`,
    runningAccent: `#F5B74C`,
    downloadAccent: `#49D98D`,
    white: `#FFFFFF`,
    black: `#000000`,
    panelFill: `#0B1116`,
    userGradientFrom: `#4FE0D6`,
    userGradientTo: `#0E8F86`,
    userText: `#021412`,
    compactDim: `#93A8B0`
  },
  Transcript_361_ph = {
    userFill: `#323842`,
    userAccent: `#61afef`,
    assistantFill: `#282c34`,
    thinkingDim: `#8b93a1`,
    thinkingAccent: `#61afef`,
    toolCardBg: `#21252b`,
    toolCardBorder: `#3e4451`,
    codePanelBg: `#1e2227`,
    diffAdd: `#98c379`,
    diffRemove: `#e06c75`,
    diffContext: `#8b93a1`,
    error: `#e06c75`,
    system: `#8b93a1`,
    timestamp: `#8b93a1`,
    runningAccent: `#e5c07b`,
    downloadAccent: `#98c379`,
    white: `#ffffff`,
    black: `#000000`,
    panelFill: `#2c313c`,
    userGradientFrom: `#3a404c`,
    userGradientTo: `#2c313c`,
    userText: `#d7dae0`,
    compactDim: `#8b93a1`
  },
  Transcript_361_Th = {
    background: `#f6f8fa`,
    foreground: `#1f2328`
  },
  Transcript_361_Eh = {
    background: `#f3f6f6`,
    foreground: `#17201f`
  },
  Transcript_361_eg = {
    background: `#f6f4ef`,
    foreground: `#1d1b17`
  },
  Transcript_361_tg = {
    background: `#06090C`,
    foreground: `#E4F0F2`
  },
  Transcript_361_Rh = {
    background: `#282c34`,
    foreground: `#abb2bf`
  },
  Transcript_361_ng = {
    black: `#24292f`,
    red: `#cf222e`,
    green: `#116329`,
    yellow: `#7d4e00`,
    blue: `#0969da`,
    magenta: `#8250df`,
    cyan: `#1b7c83`,
    white: `#6e7781`,
    brightBlack: `#57606a`,
    brightRed: `#a40e26`,
    brightGreen: `#1a7f37`,
    brightYellow: `#9a6700`,
    brightBlue: `#218bff`,
    brightMagenta: `#a475f9`,
    brightCyan: `#3192aa`,
    brightWhite: `#8c959f`
  },
  Transcript_361_nh = {
    black: `#2b2f36`,
    red: `#e06c75`,
    green: `#98c379`,
    yellow: `#e5c07b`,
    blue: `#61afef`,
    magenta: `#c678dd`,
    cyan: `#56b6c2`,
    white: `#abb2bf`,
    brightBlack: `#5c6370`,
    brightRed: `#e06c75`,
    brightGreen: `#98c379`,
    brightYellow: `#e5c07b`,
    brightBlue: `#61afef`,
    brightMagenta: `#c678dd`,
    brightCyan: `#56b6c2`,
    brightWhite: `#ffffff`
  },
  THEMES = {
    blue: {
      id: `blue`,
      label: `蓝灰`,
      color_scheme: `light`,
      shell: Transcript_361_h,
      bubble: {
        roles: Transcript_361_xh,
        canvas: Transcript_361_Th
      },
      terminal: {
        ansi: Transcript_361_ng,
        canvas: {
          background: `#ffffff`,
          foreground: `#1f2328`
        }
      },
      first_frame: {
        body_bg: `#f6f8fa`,
        body_ink: `#1f2328`,
        skeleton_bg: `#f6f8fa`,
        skeleton_note: `#59636e`,
        spinner_track: `#d8dee4`,
        spinner_accent: `#0969da`
      }
    },
    teal: {
      id: `teal`,
      label: `青绿`,
      color_scheme: `light`,
      shell: Transcript_361_vh,
      bubble: {
        roles: Transcript_361_Sh,
        canvas: Transcript_361_Eh
      },
      terminal: {
        ansi: Transcript_361_ng,
        canvas: {
          background: `#ffffff`,
          foreground: `#17201f`
        }
      },
      first_frame: {
        body_bg: `#f3f6f6`,
        body_ink: `#17201f`,
        skeleton_bg: `#f3f6f6`,
        skeleton_note: `#4f625e`,
        spinner_track: `#d9e2df`,
        spinner_accent: `#0f766e`
      }
    },
    warm: {
      id: `warm`,
      label: `石墨暖调`,
      color_scheme: `light`,
      shell: Transcript_361_yh,
      bubble: {
        roles: Transcript_361_Ch,
        canvas: Transcript_361_eg
      },
      terminal: {
        ansi: Transcript_361_ng,
        canvas: {
          background: `#fffdf9`,
          foreground: `#1d1b17`
        }
      },
      first_frame: {
        body_bg: `#f6f4ef`,
        body_ink: `#1d1b17`,
        skeleton_bg: `#f6f4ef`,
        skeleton_note: `#645d52`,
        spinner_track: `#e4dfd4`,
        spinner_accent: `#b45309`
      }
    },
    cryo: {
      id: `cryo`,
      label: `寒光`,
      color_scheme: `dark`,
      shell: Transcript_361_bh,
      bubble: {
        roles: Transcript_361_wh,
        canvas: Transcript_361_tg
      },
      terminal: {
        ansi: {
          black: `#1C2A31`,
          red: `#F26D6D`,
          green: `#49D98D`,
          yellow: `#F5C04C`,
          blue: `#6FA8FF`,
          magenta: `#B49CF5`,
          cyan: `#4FE0D6`,
          white: `#B7C7CD`,
          brightBlack: `#6B7F87`,
          brightRed: `#FF8A8A`,
          brightGreen: `#6FF0AE`,
          brightYellow: `#FFD97A`,
          brightBlue: `#9BC3FF`,
          brightMagenta: `#CDBBFF`,
          brightCyan: `#7DF3EA`,
          brightWhite: `#E4F0F2`
        },
        canvas: {
          background: `#04070A`,
          foreground: `#E4F0F2`
        }
      },
      first_frame: {
        body_bg: `#06090C`,
        body_ink: `#E4F0F2`,
        skeleton_bg: `#06090C`,
        skeleton_note: `#93A8B0`,
        spinner_track: `#1C2A31`,
        spinner_accent: `#4FE0D6`
      }
    },
    "one-dark": {
      id: `one-dark`,
      label: `One Dark Pro`,
      color_scheme: `dark`,
      shell: Transcript_361_oh,
      bubble: {
        roles: Transcript_361_ph,
        canvas: Transcript_361_Rh
      },
      terminal: {
        ansi: Transcript_361_nh,
        canvas: {
          background: `#282c34`,
          foreground: `#abb2bf`
        }
      },
      first_frame: {
        body_bg: `#282c34`,
        body_ink: `#abb2bf`,
        skeleton_bg: `#282c34`,
        skeleton_note: `#8b93a1`,
        spinner_track: `#3e4451`,
        spinner_accent: `#61afef`
      }
    }
  };

// ── FunctionDeclaration · Helper_362_ig
export function Helper_362_ig(e) {
  return typeof e == `string` && THEME_IDS.includes(e);
}

// ── FunctionDeclaration · Helper_464_hy
export function Helper_464_hy(e) {
  let t = Util_462_dy.get(e);
  t && (t.last_structured_event_ts = Helper_462_py(), t.tokens_growing = !1);
}

// ── FunctionDeclaration · Helper_468_yy
export function Helper_468_yy() {
  let e = Helper_462_py();
  for (let [t, n] of Util_462_dy) {
    let r = e - n.last_structured_event_ts;
    n.tokens_growing && r > Util_462_cy ? (Util_467_vy?.(t), n.tokens_growing = !1, n.last_structured_event_ts = e) : r > Util_462_ly && (Util_467_vy?.(t), n.last_structured_event_ts = e);
  }
}

// ── FunctionDeclaration · Helper_526_c3
function Helper_526_c3(e, t) {
  return e.type === `leaf` ? {
    type: `leaf`,
    pane_id: e.id,
    is_highlight: e.id === t
  } : {
    type: `split`,
    direction: e.direction,
    ratio: e.ratio ?? .5,
    children: [Helper_526_c3(e.children[0], t), Helper_526_c3(e.children[1], t)]
  };
}

// ── FunctionDeclaration · WithRoot
export function WithRoot({
  root: e,
  highlight_pane_id: t,
  on_focus_pane: n
}) {
  let r = Helper_526_c3(e, t);
  return jsxRuntime.jsx(`div`, {
    onClick: e => {
      e.stopPropagation(), n?.(t);
    },
    draggable: !1,
    style: {
      width: 22,
      height: 16,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 3,
      padding: 1.5,
      cursor: `pointer`,
      display: `flex`,
      flexShrink: 0,
      boxSizing: `border-box`,
      background: DESIGN_TOKENS.canvas
    },
    children: MinimapActiveView(r)
  });
}

// ── FunctionDeclaration · RefreshUpdateView
export function RefreshUpdateView() {
  let e = useServerHelloStore(e => e.banner_visible),
    t = useServerHelloStore(e => e.DismissForSession);
  return e ? jsxRuntime.jsxs(`div`, {
    style: {
      display: `flex`,
      alignItems: `center`,
      gap: 12,
      padding: `6px 12px`,
      background: DESIGN_TOKENS.warning,
      color: DESIGN_TOKENS.on_primary,
      fontSize: 13
    },
    children: [jsxRuntime.jsx(`span`, {
      children: `页面已更新，建议刷新（当前页面可能是旧版本）`
    }), jsxRuntime.jsx(`button`, {
      onClick: () => {
        location.reload();
      },
      style: {
        cursor: `pointer`
      },
      children: `刷新`
    }), jsxRuntime.jsx(`button`, {
      onClick: t,
      style: {
        cursor: `pointer`
      },
      children: `忽略`
    })]
  }) : null;
}

// ── FunctionDeclaration · Helper_707_dC
export function Helper_707_dC(e) {
  let t = e.display_name,
    n = (e.content_type || ``).split(`;`)[0].toLowerCase();
  return /\.(svg|html?)$/i.test(t) || n === `image/svg+xml` ? `text` : /^image\/(png|jpeg|webp|gif|avif|bmp)$/.test(n) || /\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(t) ? `image` : n.startsWith(`text/`) || /^application\/(json|xml|javascript|yaml)$/.test(n) || /\.(txt|log|md|mdx|css|[cm]?[jt]sx?|sh|bash|zsh|java|py|c|cpp|h|hpp|jsonl?|xml|ya?ml|csv|rs|go|sql|toml|vue|ini|rb|php|swift|kt|diff|patch)$/i.test(t) ? `text` : `info`;
}

// ── VariableDeclaration · Transcript_714_vC
var Transcript_714_vC = /(\/\/.*$|#.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:const|let|var|export|import|return|if|else|from|function|for|while|class|def|async|await|true|false|null|git|npm|node|python3?|cd|echo|diff|status|add|show|type|interface|new|try|catch|throw|in|of|switch|case|break)\b|--?[a-zA-Z][\w-]*|\b\d+(?:\.\d+)?\b)/g;

// ── FunctionDeclaration · TokView
export function TokView(e) {
  return e.length > 4e3 ? e : e.split(Transcript_714_vC).map((e, t) => {
    if (!(t % 2)) return e;
    let n = /^(\/\/|#)/.test(e) ? `comment` : /^['"]/.test(e) ? `literal` : /^[-0-9]/.test(e) ? `number` : `keyword`;
    return jsxRuntime.jsx(`span`, {
      className: `sessionDae-tok-` + n,
      children: e
    }, t);
  });
}

// ── VariableDeclaration · BUBBLE_COLOR_TOKENS, Transcript_722_EC, UI_THEME_TOKENS
export var BUBBLE_COLOR_TOKENS = {
    userFill: CssVarRef_(`userFill`),
    userAccent: CssVarRef_(`userAccent`),
    assistantFill: CssVarRef_(`assistantFill`),
    thinkingDim: CssVarRef_(`thinkingDim`),
    thinkingAccent: CssVarRef_(`thinkingAccent`),
    toolCardBg: CssVarRef_(`toolCardBg`),
    toolCardBorder: CssVarRef_(`toolCardBorder`),
    codePanelBg: CssVarRef_(`codePanelBg`),
    diffAdd: CssVarRef_(`diffAdd`),
    diffRemove: CssVarRef_(`diffRemove`),
    diffContext: CssVarRef_(`diffContext`),
    error: CssVarRef_(`error`),
    system: CssVarRef_(`system`),
    timestamp: CssVarRef_(`timestamp`),
    runningAccent: CssVarRef_(`runningAccent`),
    downloadAccent: CssVarRef_(`downloadAccent`),
    white: CssVarRef_(`white`),
    black: CssVarRef_(`black`),
    panelFill: CssVarRef_(`panelFill`),
    userGradientFrom: CssVarRef_(`userGradientFrom`),
    userGradientTo: CssVarRef_(`userGradientTo`),
    userText: CssVarRef_(`userText`),
    compactDim: CssVarRef_(`compactDim`)
  },
  Transcript_722_EC = CssVarRef_(`canvasBackground`),
  UI_THEME_TOKENS = {
    background: Transcript_722_EC,
    foreground: CssVarRef_(`canvasForeground`),
    fontFamilyUi: `-apple-system, "Segoe UI", "PingFang SC", sans-serif`,
    fontFamilyMono: `"Menlo","Monaco","Cascadia Code","Courier New",monospace`,
    fontSize: 14.5,
    lineHeight: 1.68,
    radius: 16,
    spacing: 8,
    canvasBackdrop: `radial-gradient(1000px 340px at 12% -6%, ${Helper_723_Z(BUBBLE_COLOR_TOKENS.userAccent, .1)}, transparent 60%), radial-gradient(760px 300px at 96% 108%, ${Helper_723_Z(BUBBLE_COLOR_TOKENS.downloadAccent, .05)}, transparent 60%), ${Transcript_722_EC}`
  };

// ── VariableDeclaration · Transcript_724_ew, Transcript_724_tw
export var Transcript_724_ew = {
    "text/plain": {
      extensions: [`.txt`],
      label: `TXT`,
      renderer: `text`
    },
    "application/pdf": {
      extensions: [`.pdf`],
      label: `PDF`,
      renderer: `pdf`
    },
    "text/markdown": {
      extensions: [`.md`, `.markdown`],
      label: `MD`,
      renderer: `code`
    },
    "text/csv": {
      extensions: [`.csv`],
      label: `CSV`,
      renderer: `code`
    },
    "text/tab-separated-values": {
      extensions: [`.tsv`],
      label: `TSV`,
      renderer: `code`
    },
    "text/x-log": {
      extensions: [`.log`],
      label: `LOG`,
      renderer: `code`
    },
    "application/json": {
      extensions: [`.json`],
      label: `JSON`,
      renderer: `code`
    },
    "application/yaml": {
      extensions: [`.yaml`, `.yml`],
      label: `YAML`,
      renderer: `code`
    },
    "application/xml": {
      extensions: [`.xml`],
      label: `XML`,
      renderer: `code`
    },
    "application/toml": {
      extensions: [`.toml`],
      label: `TOML`,
      renderer: `code`
    },
    "text/html": {
      extensions: [`.html`, `.htm`],
      label: `HTML`,
      renderer: `code`
    },
    "text/css": {
      extensions: [`.css`],
      label: `CSS`,
      renderer: `code`
    },
    "text/javascript": {
      extensions: [`.js`, `.mjs`, `.cjs`],
      label: `JS`,
      renderer: `code`
    },
    "text/typescript": {
      extensions: [`.ts`],
      label: `TS`,
      renderer: `code`
    },
    "text/jsx": {
      extensions: [`.jsx`],
      label: `JSX`,
      renderer: `code`
    },
    "text/tsx": {
      extensions: [`.tsx`],
      label: `TSX`,
      renderer: `code`
    },
    "text/x-python": {
      extensions: [`.py`],
      label: `PY`,
      renderer: `code`
    },
    "text/x-java": {
      extensions: [`.java`],
      label: `JAVA`,
      renderer: `code`
    },
    "text/x-go": {
      extensions: [`.go`],
      label: `GO`,
      renderer: `code`
    },
    "text/x-rust": {
      extensions: [`.rs`],
      label: `RS`,
      renderer: `code`
    },
    "text/x-c": {
      extensions: [`.c`, `.h`],
      label: `C`,
      renderer: `code`
    },
    "text/x-c++": {
      extensions: [`.cpp`, `.hpp`, `.cc`],
      label: `CPP`,
      renderer: `code`
    },
    "text/x-shellscript": {
      extensions: [`.sh`],
      label: `SH`,
      renderer: `code`
    },
    "application/sql": {
      extensions: [`.sql`],
      label: `SQL`,
      renderer: `code`
    },
    "text/x-vue": {
      extensions: [`.vue`],
      label: `VUE`,
      renderer: `code`
    },
    "image/png": {
      extensions: [`.png`],
      label: `PNG`,
      renderer: `image`
    },
    "image/jpeg": {
      extensions: [`.jpg`, `.jpeg`],
      label: `JPG`,
      renderer: `image`
    },
    "image/gif": {
      extensions: [`.gif`],
      label: `GIF`,
      renderer: `image`
    },
    "image/webp": {
      extensions: [`.webp`],
      label: `WEBP`,
      renderer: `image`
    },
    "image/bmp": {
      extensions: [`.bmp`],
      label: `BMP`,
      renderer: `image`
    },
    "image/avif": {
      extensions: [`.avif`],
      label: `AVIF`,
      renderer: `image`
    },
    "image/svg+xml": {
      extensions: [`.svg`],
      label: `SVG`,
      renderer: `image`
    },
    "audio/mpeg": {
      extensions: [`.mp3`],
      label: `MP3`,
      renderer: `audio`
    },
    "audio/wav": {
      extensions: [`.wav`],
      label: `WAV`,
      renderer: `audio`
    },
    "video/mp4": {
      extensions: [`.mp4`],
      label: `MP4`,
      renderer: `video`
    },
    "video/quicktime": {
      extensions: [`.mov`],
      label: `MOV`,
      renderer: `video`
    },
    "video/webm": {
      extensions: [`.webm`],
      label: `WEBM`,
      renderer: `video`
    },
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": {
      extensions: [`.docx`],
      label: `DOCX`,
      renderer: `office`
    },
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
      extensions: [`.xlsx`],
      label: `XLSX`,
      renderer: `office`
    },
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": {
      extensions: [`.pptx`],
      label: `PPTX`,
      renderer: `office`
    },
    "application/msword": {
      extensions: [`.doc`],
      label: `DOC`,
      renderer: `info`
    },
    "application/vnd.ms-excel": {
      extensions: [`.xls`],
      label: `XLS`,
      renderer: `info`
    },
    "application/vnd.ms-powerpoint": {
      extensions: [`.ppt`],
      label: `PPT`,
      renderer: `info`
    },
    "application/rtf": {
      extensions: [`.rtf`],
      label: `RTF`,
      renderer: `info`
    },
    "application/vnd.oasis.opendocument.text": {
      extensions: [`.odt`],
      label: `ODT`,
      renderer: `info`
    },
    "application/vnd.oasis.opendocument.spreadsheet": {
      extensions: [`.ods`],
      label: `ODS`,
      renderer: `info`
    },
    "application/vnd.oasis.opendocument.presentation": {
      extensions: [`.odp`],
      label: `ODP`,
      renderer: `info`
    },
    "application/vnd.apple.pages": {
      extensions: [`.pages`],
      label: `PAGES`,
      renderer: `info`
    },
    "application/vnd.apple.numbers": {
      extensions: [`.numbers`],
      label: `NUMBERS`,
      renderer: `info`
    },
    "application/vnd.apple.keynote": {
      extensions: [`.keynote`],
      label: `KEYNOTE`,
      renderer: `info`
    },
    "image/heic": {
      extensions: [`.heic`],
      label: `HEIC`,
      renderer: `info`
    },
    "image/tiff": {
      extensions: [`.tif`, `.tiff`],
      label: `TIF`,
      renderer: `info`
    },
    "application/zip": {
      extensions: [`.zip`],
      label: `ZIP`,
      renderer: `info`
    }
  },
  Transcript_724_tw = RegExp(`\\.(` + Object.values(Transcript_724_ew).flatMap(e => e.extensions.map(e => e.slice(1))).join(`|`) + `)\\b`, `i`);

// ── FunctionDeclaration · Helper_725_nw
export function Helper_725_nw(e) {
  for (let t = e.length - 1; t >= 0; t--) {
    let n = e[t];
    if (!(n.kind !== `assistant` || n.isStreaming) && Transcript_724_tw.test(n.text)) return n.key;
  }
}

// ── FunctionDeclaration · Helper_727_sw
export function Helper_727_sw(e) {
  for (let t = e.length - 1; t >= 0; t--) if (e[t].type === `tool_result`) return e[t].id;
  return ``;
}

// ── FunctionDeclaration · Helper_729_lw
export function Helper_729_lw(e, t) {
  return e?.sessionId === t && [e.id, e.version, e.path, e.name].every(e => typeof e == `string` && !!e) && Number.isSafeInteger(e.size) && e.size >= 0 && typeof e.sha256 == `string` && /^[0-9a-f]{64}$/.test(e.sha256) && !/[/\\\x00-\x1f]/.test(e.name) && e.path.split(/[/\\]/).pop() === e.name && typeof e.mime == `string` && Object.prototype.hasOwnProperty.call(Transcript_724_ew, e.mime) && Transcript_724_ew[e.mime].extensions.some(t => e.name.toLowerCase().endsWith(t));
}

// ── FunctionDeclaration · Helper_779_mE
export function Helper_779_mE(e, t, n, r) {
  for (let i = t; i < e.length; i++) {
    let t = e[i];
    switch (t.type) {
      case `assistant_message`:
        n.firstIndex === null && (n.firstIndex = i), n.lastIndex = i, n.lastId = Helper_778_pE(i, t.id), t.status === `complete` ? n.thinkingStreaming = !1 : t.content?.thinking && (n.thinkingStreaming = !0, n.thinkingStartMs ??= t.time), (t.content?.text?.length ?? 0) > 8192 ? Helper_787_SE(n, r, i, t.content?.text ?? ``, t.content?.thinking ?? ``, t.id) : (t.content?.text && (n.textParts.push(t.content.text), n.textChunkBytes += t.content.text.length, n.fenceCount += Helper_788_CE(t.content.text), n.chunkEndsAtNewline = t.content.text.endsWith(`
`)), t.content?.thinking && (n.thinkingParts.push(t.content.thinking), n.chunkEndsAtNewline = t.content.thinking.endsWith(`
`)), Helper_785_bE(n, r));
        break;
      case `user_message`:
        Helper_776_dE(t) && (Helper_783_vE(n, r, `group:${t.id}`, t.id), r.push({
          kind: `record`,
          key: `rec:${t.id}`,
          record: t
        }));
        break;
      case `tool_call`:
        Helper_783_vE(n, r, `group:tool:${n.lastId}`, null);
        break;
      case `tool_result`:
      case `param_change`:
      case `status_change`:
        break;
      default:
        r.push({
          kind: `record`,
          key: `rec:${t.id}`,
          record: t
        });
    }
  }
}

// ── FunctionDeclaration · Helper_810_tO
function Helper_810_tO(e) {
  if (!Helper_796_mD(e)) return null;
  let t = {
    chars: 0
  };
  if (e.v !== 1 || !function (e, t) {
    return !(!Helper_797_hD(e.title, t) || !Helper_797_hD(e.summary, t));
  }(e, t)) return null;
  switch (e.kind) {
    case `sections`:
      return !Helper_799_D(e.readonly) || !Helper_807_TD(e.sections, t) ? null : e;
    case `context`:
      {
        if (!Helper_797_hD(e.note, t)) return null;
        let n = Helper_801_yD(e.meters, Util_795_uD);
        if (n === null) return null;
        for (let e of n) if (!Helper_808_ED(e, t)) return null;
        return Helper_807_TD(e.sections, t) ? e : null;
      }
    case `diff`:
      {
        if (!Helper_797_hD(e.note, t) || e.readonly !== void 0 && e.readonly !== !0) return null;
        let n = Helper_801_yD(e.files, Util_795_dD);
        if (n === null) return null;
        for (let e of n) if (!Helper_809_eO(e, t)) return null;
        return e;
      }
    default:
      return null;
  }
}

// ── FunctionDeclaration · Helper_812_iO
function Helper_812_iO(e) {
  let t = new Map();
  for (let n = 0; n < e.length; n++) {
    let r = e[n];
    if (r.type !== `tool_call`) continue;
    let i = typeof r.content?.tool_use_id == `string` ? r.content.tool_use_id : ``;
    if (i === ``) continue;
    let a = t.get(i);
    a === void 0 ? t.set(i, {
      call: r,
      callIndex: n,
      result: void 0,
      resultIndex: -1,
      state: `running`,
      isLatestBash: !1,
      fold: Helper_817_pO(r.content?.tool_name, r.content?.tool_args)
    }) : r.status === `complete` && a.call.status !== `complete` && (a.call = r, a.fold = Helper_817_pO(r.content?.tool_name, r.content?.tool_args));
  }
  for (let n = 0; n < e.length; n++) {
    let r = e[n];
    if (r.type !== `tool_result` || !r.content || typeof r.content != `object`) continue;
    let i = typeof r.content.tool_use_id == `string` ? r.content.tool_use_id : ``;
    if (i === ``) continue;
    let a = t.get(i);
    a !== void 0 && a.state === `running` && (a.result = r, a.resultIndex = n, a.state = Helper_813_aO(r.content.tool_result) ? `error` : `done`);
  }
  return Helper_814_oO(t), t;
}

// ── FunctionDeclaration · Helper_827_wO
function Helper_827_wO(e) {
  let t = e.call.content?.tool_use_id,
    n = typeof t == `string` && t !== `` ? `tool:${t}` : `tool:${e.call.id}`,
    r = typeof e.call.content?.tool_name == `string` ? e.call.content.tool_name : ``,
    i = e.state === `error` || function (e, t) {
      return e === `Edit` || e === `Write` || e === `Bash` && t;
    }(r, e.isLatestBash);
  return {
    kind: `tool`,
    key: n,
    toolName: r,
    toolArgs: e.call.content?.tool_args,
    state: e.state,
    result: e.result?.content?.tool_result,
    defaultExpanded: i,
    isLatestBash: e.isLatestBash,
    truncated: Helper_823_bO(e.call) || e.result !== void 0 && Helper_823_bO(e.result),
    time: e.call.time
  };
}

// ── FunctionDeclaration · Helper_830_ek
function Helper_830_ek(e, t) {
  let n = new Map();
  for (let t of e) {
    if (t.type !== `tool_call`) continue;
    let e = t.content?.tool_use_id,
      r = t.content?.tool_name;
    if (typeof e != `string` || e === `` || typeof r != `string`) continue;
    let i = t.content?.tool_args,
      a = (n.get(e)?.background ?? !1) || typeof i == `object` && !!i && i.run_in_background === !0;
    n.set(e, {
      tool_name: r,
      background: a
    });
  }
  let r = new Map();
  for (let t of e) {
    if (t.type !== `tool_result`) continue;
    let e = t.content?.tool_use_id,
      n = t.content?.tool_result;
    if (typeof e != `string` || e === `` || typeof n != `string` || !n.includes(`background`)) continue;
    let i = new Set(),
      a = /with ID: ([A-Za-z0-9_-]+)/g,
      o;
    for (; (o = a.exec(n)) !== null;) {
      let e = o[1];
      e !== void 0 && i.add(e);
    }
    i.size > 0 && r.set(e, i);
  }
  let i = new Set(),
    a = new Set();
  for (let o of e) {
    if (o.type !== `task_started`) continue;
    let e = o.content?.task_id,
      s = o.content?.tool_use_id;
    if (typeof e != `string` || e === `` || typeof s != `string` || s === `` || t.has(e) || o.agent_id != null && e === o.agent_id) continue;
    let c = n.get(s);
    c !== void 0 && c.tool_name !== `Monitor` && c.tool_name !== `Agent` && c.tool_name !== `Task` && (c.background || r.get(s)?.has(e) === !0 ? a.add(e) : i.add(e));
  }
  return {
    suppressed_: i,
    backgrounded_: a
  };
}

// ── FunctionDeclaration · Helper_835_ak
export function Helper_835_ak(e) {
  let t = e.content;
  if (typeof t != `object` || !t) return null;
  let n = e.metadata?.local_command;
  if (typeof n != `object` || !n) return null;
  let r = n,
    i = r.name,
    a = r.phase;
  if (typeof i != `string` || i === `` || a !== `result` && a !== `jsx`) return null;
  let o = t.text;
  if (typeof o != `string`) return null;
  let s = Helper_792_rD(o);
  if (s === null) return null;
  let c = r.view === void 0 ? null : Helper_810_tO(r.view);
  return {
    name: i,
    phase: a,
    args: s.args,
    body: s.body,
    event_id: e.id,
    ...(c === null ? {} : {
      view: c
    })
  };
}

// ── FunctionDeclaration · Helper_839_lk
export function Helper_839_lk(e, t) {
  let n = t?.agent_task_ids ?? Helper_829_EO(e),
    r = Helper_830_ek(e, n),
    i = Helper_831_tk(e),
    a = new Set();
  for (let t of e) if (t.type === `system`) {
    let e = t.metadata?.message_removed?.input_id;
    typeof e == `string` && e !== `` && a.add(e);
  }
  let o = Helper_812_iO(e),
    s = t?.now_ms !== void 0,
    c = s ? Helper_836_ok(e) : null,
    l = [];
  if (c !== null) for (let e of c.rows) l.push(e);
  let u = null,
    d = new Map();
  for (let t = 0; t < e.length; t++) d.set(e[t].id, t);
  let f = function (e) {
    return Helper_781_gE(e, null).items;
  }(e);
  for (let o of f) if (o.kind === `group`) {
    let n = !1,
      r = ``;
    for (let t = o.firstIndex; t <= o.lastIndex && t < e.length; t++) {
      let i = e[t];
      typeof i.content != `string` && (i.type === `assistant_message` && Helper_823_bO(i) && (n = !0), i.type === `assistant_message` && (r = Input_4(i, e[o.firstIndex].time) || r));
    }
    let i = {
      anchor: o.firstIndex,
      item: {
        kind: `assistant`,
        key: o.key,
        ...(r ? {
          replyStats: r
        } : {}),
        text: o.text,
        thinking: o.thinking,
        truncated: n,
        time: e[o.firstIndex]?.time,
        ...(o.isStreaming === !0 && t?.session_streaming === !0 ? {
          isStreaming: !0
        } : {}),
        ...(o.thinkingStartMs === void 0 ? {} : {
          thinkingStartMs: o.thinkingStartMs
        })
      }
    };
    o.key === `open-tail` && (u = i), l.push(i);
  } else {
    let e = d.get(o.record.id);
    if (e === void 0) continue;
    let t = Helper_828_TO(o.record, n, r, i, s, a);
    t !== null && l.push({
      anchor: e,
      item: t
    });
  }
  let p = null,
    m = new Set();
  for (let t = 0; t < e.length; t++) {
    let n = e[t];
    if (typeof n.content == `string`) n.type === `tui_dialog` || n.type === `todo_update` || n.type === `queue_state` || s && Helper_832_nk(n) || Helper_833_rk(n) || Helper_834_ik(n) || l.push({
      anchor: t,
      item: {
        kind: `system`,
        key: `rec:${n.id}`,
        text: Util_811_nO,
        truncated: !0,
        time: n.time
      }
    });else if (n.content && typeof n.content == `object`) switch (n.type) {
      case `tool_call`:
        {
          let e = typeof n.content.tool_use_id == `string` ? n.content.tool_use_id : ``;
          if (e !== ``) {
            if (m.has(e)) break;
            m.add(e);
          }
          let r = e === `` ? void 0 : o.get(e);
          r !== void 0 && r.fold.foldable ? (p === null && (p = Helper_824_xO(t, e, n.time)), Helper_825_SO(p, r)) : (Helper_826_CO(p, l), p = null, r !== void 0 && l.push({
            anchor: t,
            item: Helper_827_wO(r)
          }));
          break;
        }
      case `tool_result`:
        {
          let e = typeof n.content.tool_use_id == `string` ? n.content.tool_use_id : ``,
            t = e === `` ? void 0 : o.get(e);
          t !== void 0 && t.result === n && !t.fold.foldable && (Helper_826_CO(p, l), p = null);
          break;
        }
      case `assistant_message`:
        n.content.text && (Helper_826_CO(p, l), p = null);
        break;
      case `user_message`:
        Helper_822_yO(n) && (Helper_826_CO(p, l), p = null);
    }
  }
  Helper_826_CO(p, l), l.sort((e, t) => e.anchor - t.anchor), t?.session_streaming === !0 && u !== null && (l.splice(l.indexOf(u), 1), l.push(u)), c !== null && c.last_unmatched_start !== null && Helper_837_sk(e, t?.session_streaming === !0, t?.now_ms) && l.push({
    anchor: e.length,
    item: {
      kind: `compact`,
      key: c.last_unmatched_start.id,
      state: `live`,
      start_ms: c.last_unmatched_start.start_ms,
      time: c.last_unmatched_start.start_ms,
      ...(c.last_unmatched_start.trigger === void 0 ? {} : {
        trigger: c.last_unmatched_start.trigger
      })
    }
  });
  let h = Helper_789_wE(e),
    g = [],
    _ = e.length;
  for (let e of [...h.pending, ...h.flushing]) g.push({
    anchor: _++,
    item: {
      kind: `queued`,
      key: `q:${e.id}`,
      id: e.id,
      text: e.text,
      mode: e.mode,
      terminal: t?.session_alive === !1
    }
  });
  return l.push(...g), l.map(e => e.item);
}
