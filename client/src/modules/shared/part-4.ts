// sessionDae/client/src/modules/shared/part-4.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：shared — 通用工具：排序/搜索/路径/格式化/剪贴板等纯函数与小组件。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import { MarkedLexer, MarkedClass, markedDiffChars, markedDiffLines } from "../vendor/marked";
import { Helper_13_x, Helper_372_mg } from "./part-1.ts";
import { DESIGN_TOKENS } from "./tokens.ts";
import { Helper_608_ux } from "./part-2.ts";

// ── FunctionDeclaration · Helper_950_nF
export function Helper_950_nF(e, t, n = 3) {
  let r = markedDiffLines(e, t),
    i = [],
    a = 1,
    o = 1,
    c = 0,
    u = 0,
    d = [];
  return r.forEach(e => {
    e.value.split(`
`).filter((e, t, n) => t !== n.length - 1 || e !== ``).forEach(t => {
      if (e.removed) d.push({
        line: t,
        lineNum: a,
        index: i.length
      }), i.push({
        type: `remove`,
        content: t,
        oldLineNumber: a++
      }), u++;else if (e.added) {
        let e = !1;
        if (d.length > 0) {
          let n = Helper_951_rF(t, d.map(e => e.line));
          if (n !== -1) {
            let r = d[n];
            d.splice(n, 1);
            let a = function (e, t) {
              return markedDiffChars(e, t).map(e => ({
                value: e.value,
                added: e.added,
                removed: e.removed
              }));
            }(r.line, t);
            i[r.index].tokens = a.filter(e => !e.added), i.push({
              type: `add`,
              content: t,
              newLineNumber: o++,
              tokens: a.filter(e => !e.removed)
            }), e = !0;
          }
        }
        e || i.push({
          type: `add`,
          content: t,
          newLineNumber: o++
        }), c++;
      } else i.push({
        type: `normal`,
        content: t,
        oldLineNumber: a++,
        newLineNumber: o++
      });
    });
  }), {
    hunks: Helper_954_oF(i, n),
    stats: {
      additions: c,
      deletions: u
    }
  };
}

// ── FunctionDeclaration · Helper_951_rF
function Helper_951_rF(e, t) {
  if (t.length === 0) return -1;
  let n = -1,
    r = 0;
  return t.forEach((t, i) => {
    let a = Helper_952_iF(e, t);
    a > r && a > .3 && (r = a, n = i);
  }), n;
}

// ── FunctionDeclaration · Helper_952_iF
function Helper_952_iF(e, t) {
  if (e === t) return 1;
  if (!e || !t) return 0;
  let n = e.split(``),
    r = t.split(``),
    i = Math.max(n.length, r.length);
  if (i === 0) return 1;
  let a = 0,
    o = Math.min(n.length, r.length);
  for (let e = 0; e < o; e++) n[e] === r[e] && a++;
  let s = Helper_953_aF(e, t).reduce((e, t) => e + t.length, 0) / i;
  return (a / i + s) / 2;
}

// ── FunctionDeclaration · Helper_953_aF
function Helper_953_aF(e, t) {
  let n = [];
  for (let r = Math.min(e.length, t.length); r >= 3; r--) for (let i = 0; i <= e.length - r; i++) {
    let a = e.substring(i, i + r);
    t.includes(a) && !n.some(e => e.includes(a)) && n.push(a);
  }
  return n;
}

// ── FunctionDeclaration · Helper_954_oF
function Helper_954_oF(e, t) {
  let n = [],
    r = e.map((e, t) => ({
      ...e,
      index: t
    })).filter(e => e.type !== `normal`);
  if (r.length === 0) return e.length > 0 && n.push({
    oldStart: 1,
    oldLines: e.filter(e => e.oldLineNumber).length,
    newStart: 1,
    newLines: e.filter(e => e.newLineNumber).length,
    lines: e
  }), n;
  let i = [],
    a = -1;
  if (r.forEach((o, s) => {
    let c = Math.max(0, o.index - t),
      l = Math.min(e.length - 1, o.index + t);
    for (let t = Math.max(a + 1, c); t <= l; t++) i.push(e[t]);
    a = l;
    let u = r[s + 1];
    if (u && u.index - l > t * 2) {
      if (i.length > 0) {
        let e = i[0];
        n.push({
          oldStart: e.oldLineNumber || 1,
          oldLines: i.filter(e => e.oldLineNumber).length,
          newStart: e.newLineNumber || 1,
          newLines: i.filter(e => e.newLineNumber).length,
          lines: i
        });
      }
      i = [];
    }
  }), i.length > 0) {
    let e = i[0];
    n.push({
      oldStart: e.oldLineNumber || 1,
      oldLines: i.filter(e => e.oldLineNumber).length,
      newStart: e.newLineNumber || 1,
      newLines: i.filter(e => e.newLineNumber).length,
      lines: i
    });
  }
  return n;
}

// ── FunctionDeclaration · Helper_958_uF
export function Helper_958_uF(e = {}) {
  let t = Math.max(1, e.capacity ?? 500),
    n = new Map();
  return {
    Get(e) {
      return n.get(e);
    },
    Set(e, r) {
      for (n.delete(e), n.set(e, r); n.size > t;) {
        let e = n.keys().next();
        if (e.done === !0) break;
        n.delete(e.value);
      }
    }
  };
}

// ── VariableDeclaration · Util_961_pF
export var Util_961_pF = `@keyframes bubble_tool_pulse_ { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }`;

// ── FunctionDeclaration · Helper_962_mF
export function Helper_962_mF(e) {
  let t = e.toolArgs;
  if (typeof t != `object` || !t) return [];
  let n = typeof t.file_path == `string` ? t.file_path : void 0;
  if (e.toolName === `Edit`) return [{
    filePath: n,
    oldText: typeof t.old_string == `string` ? t.old_string : ``,
    newText: typeof t.new_string == `string` ? t.new_string : ``
  }];
  if (e.toolName === `Write`) return [{
    filePath: n,
    oldText: ``,
    newText: typeof t.content == `string` ? t.content : ``
  }];
  if (e.toolName === `MultiEdit` && Array.isArray(t.edits)) {
    let e = [];
    for (let r of t.edits) {
      if (typeof r != `object` || !r) continue;
      let t = r;
      typeof t.old_string == `string` && typeof t.new_string == `string` && e.push({
        filePath: n,
        oldText: t.old_string,
        newText: t.new_string
      });
    }
    return e;
  }
  return [];
}

// ── FunctionDeclaration · Helper_967_CF
export function Helper_967_CF(e) {
  for (let t of e.split(/\r?\n/)) {
    let e = t.trim();
    if (e !== ``) return e;
  }
  return ``;
}

// ── FunctionDeclaration · Helper_968_wF
export function Helper_968_wF(e) {
  return e.length <= 60 ? e : e.slice(0, 59) + `…`;
}

// ── FunctionDeclaration · Helper_969_TF
export function Helper_969_TF(e, t, n) {
  return !Number.isInteger(e) || e < 0 ? null : `${e} ${e === 1 ? t : n}`;
}

// ── VariableDeclaration · Question
var Question = new Map([[`AskUserQuestion`, `提问`]]);

// ── FunctionDeclaration · Helper_972_tI
export function Helper_972_tI(e) {
  return Question.get(e) ?? e;
}

// ── VariableDeclaration · Util_973_nI
export var Util_973_nI = {
  Bash: `terminal`,
  Read: `file`,
  Edit: `edit`,
  MultiEdit: `edit`,
  Write: `edit`,
  Grep: `search`,
  Glob: `search`,
  WebFetch: `globe`,
  WebSearch: `globe`,
  Task: `sparkle`,
  TodoWrite: `check-square`
};

// ── FunctionDeclaration · Helper_978_dI
export function Helper_978_dI(e) {
  return Math.max(1, Math.round(e / 4));
}

// ── FunctionDeclaration · Helper_979_fI
export function Helper_979_fI(e) {
  if (e < 1e3) return String(e);
  if (e < 1e4) {
    let t = (e / 1e3).toFixed(1);
    return `${t.endsWith(`.0`) ? t.slice(0, -2) : t}k`;
  }
  return `${Math.round(e / 1e3)}k`;
}

// ── FunctionDeclaration · Helper_981_mI
export function Helper_981_mI(e) {
  return e.kind === `assistant` && e.text !== ``;
}

// ── FunctionDeclaration · Helper_982_hI
export function Helper_982_hI(e) {
  return e === `Bash`;
}

// ── FunctionDeclaration · Helper_983_gI
export function Helper_983_gI(e) {
  return e === `Read`;
}

// ── FunctionDeclaration · Helper_984_I
export function Helper_984_I(e) {
  return e === `Grep` || e === `Glob`;
}

// ── FunctionDeclaration · Helper_985_vI
export function Helper_985_vI(e) {
  return e === `Edit` || e === `Write` || e === `MultiEdit`;
}

// ── FunctionDeclaration · Helper_989_SI
export function Helper_989_SI(e) {
  let t = ``;
  for (let n of e) n.kind === `br` ? t += `
` : n.kind === `text` || n.kind === `code` ? t += n.text : n.kind === `math` ? t += n.display ? `$$${n.text}$$` : `$${n.text}$` : t += Helper_989_SI(n.children);
  return t;
}

// ── FunctionDeclaration · Helper_990_CI
export function Helper_990_CI(e) {
  switch (e.kind) {
    case `paragraph`:
    case `heading`:
      return Helper_989_SI(e.children);
    case `code_block`:
      return e.text;
    case `list`:
      return e.items.map(e => e.blocks.map(Helper_990_CI).join(` `)).join(`
`);
    case `blockquote`:
      return e.children.map(Helper_990_CI).join(`
`);
    case `table`:
      return [e.header, ...e.rows].map(e => e.map(Helper_989_SI).join(` | `)).join(`
`);
    case `hr`:
      return ``;
  }
}

// ── FunctionDeclaration · Helper_991_wI
export function Helper_991_wI(e, t) {
  if (e.length <= t) return e;
  let n = e.length - t;
  return (e.charCodeAt(n) & 64512) == 56320 && (n += 1), e.slice(n);
}

// ── FunctionDeclaration · Helper_992_TI
export function Helper_992_TI(e) {
  let t = e === 1 ? `token` : `tokens`;
  return e < 1e3 ? `${e} ${t}` : e < 1e4 && e / 1e3 < 9.95 ? `${(e / 1e3).toFixed(1)}k ${t}` : `${Math.round(e / 1e3)}k ${t}`;
}

// ── FunctionDeclaration · Helper_993_EI
export function Helper_993_EI(e) {
  return e < 1e3 ? `1s` : e < 6e4 ? `${Math.floor(e / 1e3)}s` : e < 36e5 ? `${Math.floor(e / 6e4)}m ${Math.floor(e % 6e4 / 1e3)}s` : `${Math.floor(e / 36e5)}h ${Math.floor(e % 36e5 / 6e4)}m`;
}

// ── FunctionDeclaration · Helper_1000_lL
export function Helper_1000_lL(e) {
  let {
      estimate_px: t,
      overscan_px: n = 400
    } = e,
    r = e.keys,
    i = new Map(),
    a = new Map(),
    o = null;
  function s(e) {
    let n = i.get(r[e]);
    return n === void 0 ? t(e, r.length) : n;
  }
  function c() {
    if (o !== null) return o;
    let e = Array(r.length + 1);
    e[0] = 0;
    for (let t = 0; t < r.length; t += 1) e[t + 1] = e[t] + s(t);
    return o = e, e;
  }
  function l() {
    a.clear();
    for (let e = 0; e < r.length; e += 1) a.set(r[e], e);
  }
  l();
  function u(e, t) {
    let n = r.length,
      i = 0,
      a = n;
    for (; i < a;) {
      let n = i + a >> 1;
      e[n + 1] > t ? a = n : i = n + 1;
    }
    return i;
  }
  function d(e, t) {
    let n = r.length,
      i = 0,
      a = n;
    for (; i < a;) {
      let n = i + a >> 1;
      e[n] < t ? i = n + 1 : a = n;
    }
    return i - 1;
  }
  return {
    SetKeys(e) {
      r = e, o = null, l();
    },
    Measure(e, t) {
      !Number.isFinite(t) || t < 0 || a.has(e) && i.get(e) !== t && (i.set(e, t), o = null);
    },
    Forget(e) {
      return i.delete(e) ? (o = null, !0) : !1;
    },
    Window({
      viewport_px: e,
      scroll_top_px: t
    }) {
      let i = r.length;
      if (i === 0) return {
        first: 0,
        last: -1,
        above_px: 0,
        below_px: 0
      };
      let a = c(),
        o = a[i],
        s = Math.max(0, e),
        l = Math.max(0, o - s),
        f = Math.min(Math.max(0, t), l),
        p = Math.min(u(a, f - n), i - 1),
        m = Math.max(d(a, f + s + n), p);
      return {
        first: p,
        last: m,
        above_px: a[p],
        below_px: o - a[Math.min(m + 1, i)]
      };
    },
    OffsetOf(e) {
      return c()[Math.min(Math.max(0, e), r.length)];
    },
    TotalPx() {
      return c()[r.length];
    },
    CaptureAnchor(e) {
      let t = r.length;
      if (t === 0) return null;
      let n = c();
      if (n[t] <= 0) return null;
      let i = Math.min(Math.max(0, e), n[t]),
        a = Math.min(u(n, i), t - 1);
      return {
        key: r[a],
        delta_px: i - n[a]
      };
    },
    RestoreAnchor(e, t) {
      let n = t?.fallback_scroll_top ?? 0;
      if (e === null) return n;
      let r = a.get(e.key);
      return r === void 0 ? n : c()[r] + Math.max(0, e.delta_px);
    }
  };
}

// ── FunctionDeclaration · Helper_1001_uL
export function Helper_1001_uL(e) {
  switch (e.kind) {
    case `fold`:
      return 34;
    case `tile_run`:
      return 60;
    case `user`:
      return 72;
    case `assistant`:
      return 120;
    case `tool`:
      return 64;
    case `compact`:
      return 30;
    case `system`:
      return 28;
    case `error`:
    case `queued`:
      return 56;
    default:
      return 64;
  }
}

// ── FunctionDeclaration · Helper_1011_TL
export function Helper_1011_TL(e) {
  for (let t = e.length - 1; t >= 0; --t) if (e[t].type === `user_message`) return e[t];
}

// ── FunctionDeclaration · Helper_1014_tR
export function Helper_1014_tR(e, t, n) {
  if (n) return t;
  let r = t - e,
    i;
  return r <= 0 ? t : (i = r < 70 ? 3 : Math.max(r < 200 ? 8 : 50, Math.ceil(r * .15)), Math.min(e + i, t));
}

// ── FunctionDeclaration · Helper_1015_nR
export function Helper_1015_nR(e) {
  return e === null ? 0 : Math.max(0, e);
}

// ── VariableDeclaration · Util_1017_iR, Util_1017_aR
export var Util_1017_iR = null,
  Util_1017_aR = null;

// ── FunctionDeclaration · Helper_1020_cR
export function Helper_1020_cR(e) {
  return e < 6e4 ? `${Math.floor(e / 1e3)}s` : e < 36e5 ? `${Math.floor(e / 6e4)}m ${Math.floor(e % 6e4 / 1e3)}s` : `${Math.floor(e / 36e5)}h ${Math.floor(e % 36e5 / 6e4)}m`;
}

// ── VariableDeclaration · Util_1022_uR, Util_1022_dR
export var Util_1022_uR = {
    idle: `Idle`,
    running: `Running`,
    error: `Error`
  },
  Util_1022_dR = `@keyframes bubble_meter_pulse_ { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }`;

// ── FunctionDeclaration · Helper_1025_mR
export function Helper_1025_mR(e) {
  return e < 6e4 ? `${Math.max(1, Math.ceil(e / 1e3))}s` : e < 36e5 ? `${Math.floor(e / 6e4)}m` : `${Math.floor(e / 36e5)}h`;
}

// ── FunctionDeclaration · Helper_1036_rz
export function Helper_1036_rz(e) {
  return (e?.inputTokens ?? 0) + (e?.cacheRead ?? 0) + (e?.cacheCreation ?? 0);
}

// ── VariableDeclaration · Util_1039_oz, Util_1039_sz
export var Util_1039_oz = 524288,
  Util_1039_sz = 1e3;

// ── FunctionDeclaration · Helper_1040_cz
export function Helper_1040_cz(e, t, n) {
  return e.status === `running` ? n ? `ended` : t ? `unknown` : `running` : e.status;
}

// ── FunctionDeclaration · Helper_1041_lz
export function Helper_1041_lz(e, t, n) {
  let r = t != null && e.some(e => e.task_id === t);
  return n && r ? t : !n && r ? e.find(e => e.task_id === t).status === `running` ? t : e.find(e => e.status === `running`)?.task_id ?? t : e.find(e => e.status === `running`)?.task_id ?? e[0]?.task_id;
}

// ── VariableDeclaration · Util_1042_uz
var Util_1042_uz = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]|\r(?!\n)/g;

// ── FunctionDeclaration · Helper_1043_dz
function Helper_1043_dz(e) {
  return e.replace(Util_1042_uz, ``);
}

// ── FunctionDeclaration · Helper_1044_fz
function Helper_1044_fz(e, t) {
  let n = e + t;
  if (n.length <= 524288) return {
    buf: n,
    head_dropped: !1
  };
  let r = n.length - Util_1039_oz,
    i = n.indexOf(`
`, r);
  return i !== -1 && i - r < 4096 && (r = i + 1), {
    buf: n.slice(r),
    head_dropped: !0
  };
}

// ── FunctionDeclaration · Helper_1045_pz
function Helper_1045_pz(e) {
  let t = Math.max(0, Math.floor(e / 1e3));
  if (t < 60) return `${t}s`;
  let n = Math.floor(t / 60);
  return n < 60 ? `${n}m${String(t % 60).padStart(2, `0`)}s` : `${Math.floor(n / 60)}h${String(n % 60).padStart(2, `0`)}m`;
}

// ── VariableDeclaration · Status
var Status = {
  running: `running`,
  unknown: `状态未知`,
  ended: `已结束`,
  completed: `completed`,
  failed: `failed`,
  killed: `stopped`
};

// ── FunctionDeclaration · Helper_1047_hz
export function Helper_1047_hz(e, t, n, r) {
  let i = [];
  t === `completed` || t === `failed` ? i.push(e.exit_code == null ? Status[t] : `exit ${e.exit_code}`) : i.push(Status[t]);
  let a = e.end_time ?? (t === `running` ? n : void 0);
  return a != null && e.start_time > 0 && i.push(Helper_1045_pz(a - e.start_time)), e.kind === `monitor` && i.push(`monitor`), r && i.push(`by ${r}`), i.join(` · `);
}

// ── FunctionDeclaration · Helper_1048_gz
export function Helper_1048_gz(e) {
  return e.kind === `monitor` && e.description ? e.description : e.command || e.description || e.task_id;
}

// ── VariableDeclaration · SessionStop_z, SessionStop_vz
export var SessionStop_z = {
    task_id: void 0,
    buf: ``,
    head_truncated: !1,
    error: void 0,
    next_offset: -1,
    eof: !1,
    inflight_seq: void 0,
    seq: 0,
    kill: {
      phase: `idle`
    }
  },
  SessionStop_vz = {
    accepted: `已停止`,
    not_running: `已经结束`,
    not_found: `找不到该 shell`,
    rejected: `当前无法停止`,
    timeout: `停止超时`,
    dead: `会话已结束`
  };

// ── FunctionDeclaration · Helper_1050_yz
export function Helper_1050_yz(e, t) {
  switch (t.type) {
    case `select`:
      return t.task_id === e.task_id ? e : {
        ...SessionStop_z,
        seq: e.seq,
        task_id: t.task_id
      };
    case `reset`:
      return {
        ...SessionStop_z,
        seq: e.seq,
        task_id: e.task_id
      };
    case `request`:
      return {
        ...e,
        seq: e.seq + 1,
        inflight_seq: e.seq + 1
      };
    case `output`:
      {
        if (t.task_id !== e.task_id || t.req_seq !== e.inflight_seq) return e;
        if (t.error != null) return {
          ...e,
          inflight_seq: void 0,
          error: t.error
        };
        let n = Helper_1043_dz(t.data ?? ``),
          r = e.next_offset < 0 || t.offset !== e.next_offset,
          i = Helper_1044_fz(r ? `` : e.buf, n);
        return {
          ...e,
          inflight_seq: void 0,
          error: void 0,
          buf: i.buf,
          head_truncated: (r ? t.head_truncated === !0 : e.head_truncated) || i.head_dropped,
          next_offset: t.next_offset ?? e.next_offset,
          eof: t.next_offset === t.offset
        };
      }
    case `kill_request`:
      return e.kill.phase === `idle` || e.kill.phase === `hint` ? {
        ...e,
        kill: {
          phase: `confirm`
        }
      } : e;
    case `kill_cancel`:
      return e.kill.phase === `confirm` ? {
        ...e,
        kill: {
          phase: `idle`
        }
      } : e;
    case `kill_confirm`:
      return e.kill.phase === `confirm` ? {
        ...e,
        kill: {
          phase: `pending`,
          intent_id: t.intent_id
        }
      } : e;
    case `kill_ack`:
      {
        if (e.kill.phase !== `pending` || e.kill.intent_id !== t.intent_id || t.result === `forwarded`) return e;
        let n = SessionStop_vz[t.result];
        return {
          ...e,
          kill: n ? {
            phase: `hint`,
            text: n
          } : {
            phase: `idle`
          }
        };
      }
    case `hint_clear`:
      return e.kill.phase === `hint` ? {
        ...e,
        kill: {
          phase: `idle`
        }
      } : e;
  }
}

// ── VariableDeclaration · Util_1051_bz
export var Util_1051_bz = 3e3;

// ── FunctionDeclaration · Helper_1056_Tz
export function Helper_1056_Tz(e) {
  return {
    scrollTop: e.scrollTop,
    viewportHeight: e.clientHeight,
    scrollHeight: e.scrollHeight
  };
}

// ── VariableDeclaration · File
export var File = {
  unavailable: `输出不可读`,
  gone: `输出文件已清理`
};

// ── FunctionDeclaration · Helper_1063_aB
export function Helper_1063_aB(e = 500) {
  let t = [],
    n = 0,
    r = ``,
    i = e => t[t.length - e];
  return {
    Submit(i) {
      n = 0, r = ``, i.length !== 0 && (t[t.length - 1] !== i && t.push(i), t.length > e && t.shift());
    },
    Up(e) {
      return t.length === 0 ? e : n === 0 ? (r = e, n = 1, i(1)) : n === t.length ? (n = 0, r) : (n++, i(n));
    },
    Down(e) {
      return t.length === 0 || n === 0 ? e : --n === 0 ? r : i(n);
    },
    Reset() {
      n = 0;
    },
    Entries() {
      return t;
    }
  };
}

// ── FunctionDeclaration · Helper_1064_oB
async function Helper_1064_oB(e) {
  return new Promise(t => {
    try {
      let n = e.createReader?.();
      if (n == null) return t([]);
      let r = [],
        i = () => {
          n.readEntries(e => {
            if (e.length === 0) return t(r);
            r.push(...e), i();
          }, () => t(r));
        };
      i();
    } catch {
      t([]);
    }
  });
}

// ── FunctionDeclaration · Helper_1065_sB
async function Helper_1065_sB(e) {
  return new Promise(t => {
    try {
      e.file?.(e => t(e), () => t(null));
    } catch {
      t(null);
    }
  });
}

// ── FunctionDeclaration · Helper_1066_cB
async function Helper_1066_cB(e, t, n, r) {
  if (r > 16) {
    let e = Error(`depth`);
    throw e.traversal = {
      reason: `folder_depth_limit`,
      depth: r
    }, e;
  }
  if (n.files.length >= 500) {
    let e = Error(`limit`);
    throw e.traversal = {
      reason: `folder_file_limit`,
      count: n.files.length
    }, e;
  }
  if (e.isFile) {
    let r = await Helper_1065_sB(e);
    if (r == null) return;
    n.files.push({
      relpath: t + e.name,
      file: r
    });
    return;
  }
  if (!e.isDirectory) return;
  let i = await Helper_1064_oB(e);
  if (i.length === 0) n.empty_dir_count++;else for (let a of i) await Helper_1066_cB(a, `${t}${e.name}/`, n, r + 1);
}

// ── FunctionDeclaration · Helper_1067_lB
export async function Helper_1067_lB(e) {
  let t = {
      files: [],
      empty_dir_count: 0
    },
    n = e.name || `folder`,
    r = await Helper_1064_oB(e);
  for (let e of r) await Helper_1066_cB(e, `${n}/`, t, 1);
  let i = t.files.reduce((e, t) => e + t.file.size, 0);
  return {
    files: t.files,
    root_name: n,
    total_size: i,
    file_count: t.files.length,
    empty_dir_count: t.empty_dir_count
  };
}

// ── FunctionDeclaration · Helper_1068_uB
export function Helper_1068_uB(e) {
  let t = [],
    n = !1;
  for (let r = 0; r < e.length; r++) {
    let i = e[r];
    if (i.kind !== `file`) continue;
    let a = i.getAsFile?.();
    if (a != null) {
      t.push(a);
      continue;
    }
    let o = i.webkitGetAsEntry?.();
    o != null && o.isDirectory && (n = !0);
  }
  return {
    files: t,
    has_directory: n
  };
}

// ── FunctionDeclaration · Helper_1093_xV
export function Helper_1093_xV(e, t, n) {
  let r = new Map();
  if (n) for (let e of n) {
    let t = Helper_372_mg(e.name);
    r.has(t) || r.set(t, e);
  }
  let i = [],
    a = new Set();
  for (let t of e) {
    let e = Helper_372_mg(t);
    if (e.length === 0 || a.has(e)) continue;
    a.add(e);
    let n = r.get(e),
      o = n !== void 0 && n.description !== `` ? n.description : void 0;
    i.push({
      kind: `cmd`,
      name: e,
      available: n !== void 0,
      description: o
    });
  }
  let o = new Set();
  for (let e of t) {
    let t = e.trim();
    t.length !== 0 && (o.has(t) || (o.add(t), i.push({
      kind: `txt`,
      name: e
    })));
  }
  return i;
}

// ── FunctionDeclaration · Helper_1099_eH
export function Helper_1099_eH(e) {
  if (e.total <= 0) return 0;
  let t = Math.floor(e.received / e.total * 100);
  return Math.max(0, Math.min(100, t));
}

// ── FunctionDeclaration · Helper_1100_tH
export function Helper_1100_tH(e) {
  let t = e.filename.lastIndexOf(`.`);
  if (t === -1 || t === e.filename.length - 1) return `FILE`;
  let n = e.filename.slice(t + 1).toUpperCase();
  return n.length <= 5 ? n : n.slice(0, 5);
}

// ── FunctionDeclaration · Helper_1101_nH
export function Helper_1101_nH(e) {
  return e < 1024 ? `${e}B` : e < 1048576 ? `${(e / 1024).toFixed(1)}KB` : e < 0x40000000 ? `${(e / 1048576).toFixed(1)}MB` : `${(e / 0x40000000).toFixed(1)}GB`;
}

// ── FunctionDeclaration · Helper_1106_cH
export function Helper_1106_cH(e, t, n) {
  if (!Array.isArray(e)) return !1;
  let r = e.length;
  if (r === 0 || t.length !== r + n) return !1;
  for (let n = 0; n < r; n++) {
    let r = e[n];
    if ((typeof r == `object` && r ? r.label : void 0) !== t[n]) return !1;
  }
  return !0;
}

// ── FunctionDeclaration · Helper_1110_fH
export function Helper_1110_fH(e) {
  let t = e.detail;
  if (typeof t != `object` || !t) return 0;
  let n = t.tool_input;
  if (typeof n != `object` || !n) return 0;
  let r = n.questions;
  return Array.isArray(r) ? r.length : 0;
}

// ── FunctionDeclaration · Send_2
export function Send_2(e) {
  return typeof e == `string` && e.trim().length > 0 ? `发送` : `都不是`;
}

// ── FunctionDeclaration · Helper_1123_rU
export function Helper_1123_rU(e) {
  let t = e.detail;
  if (typeof t != `object` || !t) return null;
  let n = t.tool_input;
  if (typeof n != `object` || !n) return null;
  let r = n.plan;
  return typeof r != `string` || r.trim() === `` ? null : r;
}

// ── VariableDeclaration · Util_1124_iU
export var Util_1124_iU = [];

// ── FunctionDeclaration · Helper_1126_oU
export function Helper_1126_oU(e, t) {
  let n = e.detail ?? {};
  return typeof n.action_description == `string` && n.action_description !== `` ? n.action_description : t === null ? typeof n.description == `string` && n.description !== `` ? n.description : typeof e.body == `string` ? e.body : `` : t;
}

// ── FunctionDeclaration · Helper_1127_sU
export function Helper_1127_sU(e) {
  if (typeof e != `object` || !e) return null;
  let t = e,
    n = typeof t.file_path == `string` ? t.file_path : void 0;
  return typeof t.old_string == `string` || typeof t.new_string == `string` ? {
    filePath: n,
    oldText: typeof t.old_string == `string` ? t.old_string : ``,
    newText: typeof t.new_string == `string` ? t.new_string : ``
  } : typeof t.content == `string` ? {
    filePath: n,
    oldText: ``,
    newText: typeof t.content == `string` ? t.content : ``
  } : null;
}

// ── FunctionDeclaration · Helper_1131_dU
export function Helper_1131_dU(e) {
  if (e.type !== `array` || e.items === null || typeof e.items != `object`) return !1;
  let t = e.items;
  return Array.isArray(t.enum) || t.anyOf !== void 0;
}

// ── FunctionDeclaration · Helper_1132_fU
export function Helper_1132_fU(e) {
  let t = e.requestedSchema;
  if (typeof t != `object` || !t) return {};
  let n = t.properties;
  if (typeof n != `object` || !n) return {};
  let r = {};
  for (let [e, t] of Object.entries(n)) r[e] = typeof t != `object` || !t ? {} : t;
  return r;
}

// ── FunctionDeclaration · Helper_1133_pU
export function Helper_1133_pU(e) {
  let t = e.requestedSchema;
  if (typeof t != `object` || !t) return [];
  let n = t.required;
  return Array.isArray(n) ? n.filter(e => typeof e == `string`) : [];
}

// ── FunctionDeclaration · Helper_1134_mU
export function Helper_1134_mU(e) {
  let t = {};
  for (let [n, r] of Object.entries(e)) r.default !== void 0 && (t[n] = r.default);
  return t;
}

// ── FunctionDeclaration · Helper_1136_gU
export function Helper_1136_gU(e) {
  let t = [];
  if (Array.isArray(e.enum)) {
    let n = Array.isArray(e.enumNames) ? e.enumNames : [];
    return e.enum.forEach((e, r) => {
      if (typeof e != `string` && typeof e != `number` && typeof e != `boolean`) return;
      let i = String(e),
        a = typeof n[r] == `string` ? n[r] : i;
      t.push({
        label: a,
        value: i
      });
    }), t;
  }
  if (Array.isArray(e.oneOf)) for (let n of e.oneOf) {
    if (typeof n != `object` || !n) continue;
    let e = n;
    if (e.const === void 0) continue;
    let r = String(e.const),
      i = typeof e.title == `string` ? e.title : r;
    t.push({
      label: i,
      value: r
    });
  }
  return t;
}

// ── FunctionDeclaration · Helper_1137_U
export function Helper_1137_U(e) {
  if (e.items === null || typeof e.items != `object`) return [];
  let t = e.items;
  if (Array.isArray(t.enum)) return t.enum.filter(e => typeof e == `string`).map(e => ({
    label: e,
    value: e
  }));
  if (Array.isArray(t.anyOf)) {
    let e = [];
    for (let n of t.anyOf) {
      if (typeof n != `object` || !n) continue;
      let t = n;
      if (t.const === void 0) continue;
      let r = String(t.const),
        i = typeof t.title == `string` ? t.title : r;
      e.push({
        label: i,
        value: r
      });
    }
    return e;
  }
  return [];
}

// ── FunctionDeclaration · Helper_1148_nW
export function Helper_1148_nW(e) {
  return {
    scrollTop: e.scrollTop,
    viewportHeight: e.clientHeight,
    scrollHeight: e.scrollHeight
  };
}

// ── VariableDeclaration · Util_1158_hW, Util_1158_gW
var Util_1158_hW = {
    read_column_max_width: 920,
    prose_max_width: 820,
    input_max_width: 920
  },
  Util_1158_gW = {
    read_column_max_width: 800,
    prose_max_width: 760,
    input_max_width: 800
  };

// ── FunctionDeclaration · Helper_1159_W
export function Helper_1159_W(e, t, n, r, i) {
  let a = Math.max(0, e - t),
    o = n === 1 && e >= 1024 && a >= 760,
    s = o ? r ? `docked` : `hidden` : i ? `overlay` : `hidden`;
  return {
    mode: s,
    inspector_visible: s !== `hidden`,
    dock_eligible: o,
    ...(s === `docked` ? Util_1158_hW : Util_1158_gW)
  };
}

// ── FunctionDeclaration · Helper_1160_vW
export function Helper_1160_vW(e) {
  switch (e) {
    case `completed`:
      return `已完成`;
    case `in_progress`:
      return `进行中`;
    case `pending`:
      return `待处理`;
  }
}

// ── FunctionDeclaration · Helper_1161_yW
export function Helper_1161_yW(e) {
  switch (e) {
    case `completed`:
      return `check`;
    case `in_progress`:
      return `dot`;
    case `pending`:
      return `square`;
  }
}

// ── FunctionDeclaration · Helper_1170_cG
export function Helper_1170_cG(e, t) {
  let n = e.map(e => ({
      entry: e,
      failed: !1
    })),
    r = new Set(e.map(e => e.upload_id));
  for (let e of t) r.has(e.upload_id) || n.push({
    entry: {
      id: e.upload_id,
      upload_id: e.upload_id,
      filename: e.display_name,
      display_name: e.display_name,
      size: e.total,
      content_type: `application/octet-stream`,
      is_image: !1,
      has_thumb: !1,
      created_at: 0
    },
    progress: {
      received: e.received,
      total: e.total
    },
    failed: e.failed,
    error_reason: e.error_reason
  });
  return Array.from(new Map(n.map(e => [e.entry.id, e])).values());
}

// ── VariableDeclaration · Util_1171_lG, Util_1171_uG, Util_1171_dG
export var Util_1171_lG = 3e4,
  Util_1171_uG = 0,
  Util_1171_dG = 0;

// ── FunctionDeclaration · Helper_1173_pG
export function Helper_1173_pG(e) {
  return {
    scrollTop: e.scrollTop,
    viewportHeight: e.clientHeight,
    scrollHeight: e.scrollHeight
  };
}

// ── FunctionDeclaration · Helper_1180_bG
export function Helper_1180_bG(e) {
  return e.type === `leaf` ? 1 : Helper_1180_bG(e.children[0]) + Helper_1180_bG(e.children[1]);
}

// ── VariableDeclaration · Util_1189_mK
export var Util_1189_mK = {
  wi_permission: 0,
  wi_blocked: 0,
  wi_question: 0,
  wi_stuck: 1,
  wi_idle: 1,
  wi_failed: 1,
  wi_undelivered: 2
};

// ── FunctionDeclaration · Helper_1194_yK
export function Helper_1194_yK(e, t, n = !0) {
  if (!n) return !1;
  let r = Helper_1195_bK(e?.state?.current_wake);
  return r != null && t - r <= 9e5;
}

// ── FunctionDeclaration · Helper_1195_bK
export function Helper_1195_bK(e) {
  if (typeof e != `object` || !e || typeof e.started != `string`) return null;
  let t = Date.parse(e.started);
  return Number.isFinite(t) ? t : null;
}

// ── VariableDeclaration · ProjectDelete_SK, ProjectDelete_CK, ProjectDelete_wK
export var ProjectDelete_SK = class {
    read;
    show;
    seq;
    alive;
    writing;
    refused;
    constructor(e, t) {
      this.read = e, this.show = t, this.seq = 0, this.alive = !0, this.writing = !1, this.refused = !1;
    }
    Dispose() {
      this.alive = !1;
    }
    async Load() {
      let e = ++this.seq,
        t = await this.read();
      return !this.alive || e !== this.seq ? !1 : (t.ok ? this.show({
        data: t.value,
        ...(this.refused ? {} : {
          error: null
        })
      }) : this.refused || this.show({
        error: t.error
      }), t.ok);
    }
    async Write(e, t) {
      if (!this.alive || this.writing) return null;
      this.writing = !0, this.show({
        busy: !0,
        note: null
      });
      try {
        let n = await e();
        return this.alive ? (this.refused = !n.ok, this.show({
          error: n.ok ? null : t(n)
        }), await this.Load(), n) : null;
      } finally {
        this.writing = !1, this.alive && this.show({
          busy: !1
        });
      }
    }
  },
  ProjectDelete_CK = {
    decision: `决定`,
    correction: `纠正`,
    preference: `偏好`,
    project_lesson: `项目经验`
  },
  ProjectDelete_wK = {
    active: `生效`,
    unconfirmed: `待确认`,
    expired: `已失效`,
    deleted: `已删除`,
    rejected: `已驳回`
  };

// ── FunctionDeclaration · Helper_1199_EK
export function Helper_1199_EK(e) {
  return e == null ? [] : [...new Set(e.versions ?? [])].filter(t => Number.isInteger(t) && t >= 1 && t < e.version).sort((e, t) => t - e);
}

// ── VariableDeclaration · Util_1201_tq
export var Util_1201_tq = {
  panel: {
    border: `1px solid ${DESIGN_TOKENS.hairline}`,
    borderRadius: 12,
    background: DESIGN_TOKENS.surface_pearl,
    padding: 10,
    display: `flex`,
    flexDirection: `column`,
    gap: 8,
    overflowY: `auto`,
    minHeight: 0
  },
  head: {
    display: `flex`,
    alignItems: `center`,
    gap: 10,
    flexWrap: `wrap`
  },
  title: {
    fontSize: 14,
    fontWeight: 650,
    flex: 1
  },
  check: {
    fontSize: 12,
    color: DESIGN_TOKENS.ink_muted_48,
    display: `inline-flex`,
    alignItems: `center`,
    gap: 4
  },
  hint: {
    fontSize: 12,
    color: DESIGN_TOKENS.ink_muted_48
  },
  error: {
    fontSize: 12.5,
    color: DESIGN_TOKENS.error
  },
  note: {
    fontSize: 12.5,
    color: DESIGN_TOKENS.success
  },
  muted: {
    fontSize: 12.5,
    color: DESIGN_TOKENS.ink_muted_48
  },
  row: {
    border: `1px solid ${DESIGN_TOKENS.divider_soft}`,
    borderRadius: 8,
    padding: `6px 8px`,
    display: `flex`,
    flexDirection: `column`,
    gap: 4
  },
  meta: {
    display: `flex`,
    gap: 6,
    flexWrap: `wrap`,
    alignItems: `center`,
    fontSize: 11.5,
    color: DESIGN_TOKENS.ink_muted_48
  },
  chip: {
    border: `1px solid ${DESIGN_TOKENS.hairline}`,
    borderRadius: 999,
    padding: `0 6px`
  },
  text: {
    fontSize: 13.5,
    whiteSpace: `pre-wrap`,
    wordBreak: `break-word`
  },
  textarea: {
    fontSize: 13,
    width: `100%`,
    boxSizing: `border-box`,
    fontFamily: `inherit`
  },
  actions: {
    display: `flex`,
    gap: 6,
    flexWrap: `wrap`
  },
  btn: {
    padding: `3px 8px`,
    fontSize: 12
  },
  rollback: {
    display: `flex`,
    alignItems: `center`,
    gap: 8,
    flexWrap: `wrap`,
    fontSize: 12.5,
    borderTop: `1px solid ${DESIGN_TOKENS.divider_soft}`,
    paddingTop: 8
  },
  select: {
    fontSize: 12.5
  }
};

// ── FunctionDeclaration · Helper_1202_nq
export function Helper_1202_nq() {
  return typeof Notification > `u` ? `unsupported` : Notification.permission;
}

// ── VariableDeclaration · Util_1204_iq, Util_1204_aq
export var Util_1204_iq = {
    card: {
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 12,
      background: DESIGN_TOKENS.surface_pearl,
      padding: 10,
      display: `flex`,
      flexDirection: `column`,
      gap: 6
    },
    head: {
      display: `flex`,
      alignItems: `center`,
      gap: 10
    },
    title: {
      fontSize: 14,
      fontWeight: 650,
      flex: 1
    },
    row: {
      fontSize: 13,
      display: `inline-flex`,
      alignItems: `center`,
      gap: 6
    },
    hint: {
      fontSize: 12,
      color: DESIGN_TOKENS.ink_muted_48
    },
    warn: {
      fontSize: 12.5,
      color: DESIGN_TOKENS.warning
    },
    btn: {
      padding: `3px 8px`,
      fontSize: 12
    }
  },
  Util_1204_aq = [{
    label: `每天 9:00`,
    cron: `0 9 * * *`
  }, {
    label: `工作日 9:00`,
    cron: `0 9 * * 1-5`
  }, {
    label: `每周一 10:00`,
    cron: `0 10 * * 1`
  }, {
    label: `每天 18:00`,
    cron: `0 18 * * *`
  }];

// ── FunctionDeclaration · Helper_1205_oq
function Helper_1205_oq(e, t) {
  return typeof t == `string` && t !== `` ? `${e}（${t} 时间）` : e;
}

// ── FunctionDeclaration · Helper_1206_sq
function Helper_1206_sq(e, t, n) {
  if (!/^\d+$/.test(e)) return null;
  let r = Number(e);
  return r >= t && r <= n ? r : null;
}

// ── FunctionDeclaration · Helper_1207_cq
export function Helper_1207_cq(e, t) {
  let n = e.trim().split(/\s+/);
  if (n.length !== 5) return e;
  let [r, i, a, o, s] = n,
    c = Helper_1206_sq(r, 0, 59),
    l = Helper_1206_sq(i, 0, 23);
  if (c == null || l == null || o !== `*`) return e;
  let u = `${String(l).padStart(2, `0`)}:${String(c).padStart(2, `0`)}`;
  if (a === `*` && s === `*`) return Helper_1205_oq(`每天 ${u}`, t);
  if (a === `*` && s === `1-5`) return Helper_1205_oq(`工作日 ${u}`, t);
  let d = [`日`, `一`, `二`, `三`, `四`, `五`, `六`, `日`],
    f = Helper_1206_sq(s, 0, 7);
  if (a === `*` && f != null) return Helper_1205_oq(`每周${d[f]} ${u}`, t);
  let p = Helper_1206_sq(a, 1, 31);
  return p != null && s === `*` ? Helper_1205_oq(`每月 ${p} 日 ${u}`, t) : e;
}

// ── FunctionDeclaration · Helper_1208_lq
export function Helper_1208_lq(e) {
  if (e == null) return `—`;
  let t = new Date(e);
  if (Number.isNaN(t.getTime())) return `—`;
  let n = e => String(e).padStart(2, `0`);
  return `${n(t.getMonth() + 1)}-${n(t.getDate())} ${n(t.getHours())}:${n(t.getMinutes())}`;
}

// ── VariableDeclaration · Util_1210_dq, Util_1210_fq
export var Util_1210_dq = {
    panel: {
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 12,
      background: DESIGN_TOKENS.surface_pearl,
      padding: 10,
      display: `flex`,
      flexDirection: `column`,
      gap: 8,
      overflowY: `auto`,
      minHeight: 0
    },
    head: {
      display: `flex`,
      alignItems: `center`,
      gap: 10,
      flexWrap: `wrap`
    },
    title: {
      fontSize: 14,
      fontWeight: 650,
      flex: 1
    },
    hint: {
      fontSize: 12,
      color: DESIGN_TOKENS.ink_muted_48
    },
    error: {
      fontSize: 12.5,
      color: DESIGN_TOKENS.error
    },
    muted: {
      fontSize: 12.5,
      color: DESIGN_TOKENS.ink_muted_48
    },
    row: {
      border: `1px solid ${DESIGN_TOKENS.divider_soft}`,
      borderRadius: 8,
      padding: `6px 8px`,
      display: `flex`,
      flexDirection: `column`,
      gap: 4
    },
    meta: {
      display: `flex`,
      gap: 6,
      flexWrap: `wrap`,
      alignItems: `center`,
      fontSize: 11.5,
      color: DESIGN_TOKENS.ink_muted_48
    },
    chip: {
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 999,
      padding: `0 6px`
    },
    text: {
      fontSize: 13.5,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`
    },
    actions: {
      display: `flex`,
      gap: 6,
      flexWrap: `wrap`
    },
    btn: {
      padding: `3px 8px`,
      fontSize: 12
    },
    btn_on: {
      borderColor: DESIGN_TOKENS.ink,
      fontWeight: 650
    },
    add: {
      borderTop: `1px solid ${DESIGN_TOKENS.divider_soft}`,
      paddingTop: 8,
      display: `flex`,
      flexDirection: `column`,
      gap: 6
    },
    add_title: {
      fontSize: 13,
      fontWeight: 650
    },
    field: {
      display: `flex`,
      flexDirection: `column`,
      gap: 3,
      fontSize: 12,
      color: DESIGN_TOKENS.ink_muted_48
    },
    input: {
      fontSize: 13,
      fontFamily: `inherit`,
      boxSizing: `border-box`,
      width: `100%`
    }
  },
  Util_1210_fq = {
    border: `1px solid ${DESIGN_TOKENS.hairline}`,
    borderRadius: 12,
    background: DESIGN_TOKENS.surface_pearl,
    overflow: `hidden`,
    flexShrink: 0
  };

// ── FunctionDeclaration · Helper_1211_pq
export function Helper_1211_pq(e) {
  if (e == null) return ``;
  let t = new Date(e);
  if (Number.isNaN(t.getTime())) return ``;
  let n = t.toDateString() === new Date().toDateString(),
    r = `${String(t.getHours()).padStart(2, `0`)}:${String(t.getMinutes()).padStart(2, `0`)}`;
  return n ? r : `${t.getMonth() + 1}/${t.getDate()} ${r}`;
}

// ── FunctionDeclaration · Helper_1215_q
export function Helper_1215_q(e) {
  return e.isComposing === !0 || e.keyCode === 229 ? !1 : e.key === `Enter` && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
}

// ── VariableDeclaration · ConfirmInput_
function ConfirmInput_(e) {
  return ConfirmInput_vq[e] ?? e;
}

// ── VariableDeclaration · ConfirmInput_vq, ConfirmInput_bq
var ConfirmInput_vq = {
    proposed: `待确认`,
    queued: `排队中`,
    preparing: `准备中`,
    running: `进行中`,
    waiting_input: `等待输入`,
    finished: `已完成`,
    delivering: `交付中`,
    delivered: `已交付`,
    failed: `失败`,
    dropped: `已放弃`
  },
  ConfirmInput_bq = `交付失败，等你决定`;

// ── FunctionDeclaration · Helper_1217_xq
export function Helper_1217_xq(e, t = []) {
  return e.state === `delivering` && t.some(t => t?.kind === `wi_deliver_failed` && function (e) {
    let t = e.binding;
    return typeof t == `object` && t && typeof t.work_item_id == `string` ? t.work_item_id : null;
  }(t) === e.work_item_id) ? ConfirmInput_bq : ConfirmInput_(e.state);
}

// ── VariableDeclaration · Helper_1218_Sq
export function Helper_1218_Sq(e) {
  return e === `delivered` || e === `dropped`;
}

// ── FunctionDeclaration · Helper_1219_Cq
export function Helper_1219_Cq(e, t) {
  if (e !== `revise`) return;
  let n = (t ?? ``).trim();
  return n === `` ? void 0 : {
    note: n.slice(0, 500)
  };
}

// ── VariableDeclaration · Helper_1220_wq
export function Helper_1220_wq(e) {
  return e != null && e.kind === `plan` && e.plan != null;
}

// ── FunctionDeclaration · Helper_1221_Tq
export function Helper_1221_Tq(e) {
  let t = e.filter(e => !Helper_1218_Sq(e.state)),
    n = e.filter(e => Helper_1218_Sq(e.state)),
    r = (e, t) => e.plan_id === t.plan_id ? e.seq - t.seq : e.plan_id < t.plan_id ? -1 : 1;
  return [...t.sort(r), ...n.sort(r)];
}

// ── FunctionDeclaration · Helper_1222_Eq
export function Helper_1222_Eq(e) {
  return typeof e == `string` ? Helper_608_ux(e) : null;
}

// ── VariableDeclaration · Util_1242_yJ, Util_1242_bJ
export var Util_1242_yJ = 2e4,
  Util_1242_bJ = Helper_1211_pq;

// ── VariableDeclaration · Util_1245_CJ, Util_1245_wJ
export var Util_1245_CJ = 1e3,
  Util_1245_wJ = Object.freeze({
    state: `idle`,
    success_until: null
  });

// ── FunctionDeclaration · Helper_1247_EJ
export function Helper_1247_EJ(e) {
  let t = 0;
  for (let n of e) n.state === `done` && (t += 1);
  return t;
}

// ── VariableDeclaration · Util_1249_tY, Util_1249_nY
export var Util_1249_tY = Object.freeze({
    s: 48,
    m: 56,
    l: 72
  }),
  Util_1249_nY = Object.freeze({
    s: `小`,
    m: `中`,
    l: `大`
  });

// ── FunctionDeclaration · Helper_1250_rY
export function Helper_1250_rY(e, t) {
  return Helper_1251_iY({
    x: t.w - e - 28,
    y: t.h - e - 72
  }, e, t);
}

// ── FunctionDeclaration · Helper_1251_iY
export function Helper_1251_iY(e, t, n) {
  let r = Math.max(12, n.w - t - 12),
    i = Math.max(12, n.h - t - 12),
    a = (e, t) => Number.isFinite(e) ? Math.round(Math.min(t, Math.max(12, e))) : 12;
  return {
    x: a(e.x, r),
    y: a(e.y, i)
  };
}

// ── VariableDeclaration · Helper_1252_oY
export function Helper_1252_oY() {
  return {
    suppress: !1
  };
}

// ── VariableDeclaration · Util_1252_aY
export var Util_1252_aY = 3e3;

// ── FunctionDeclaration · Helper_1253_sY
export function Helper_1253_sY(e) {
  e.suppress = !0;
}

// ── VariableDeclaration · Helper_1254_cY
export function Helper_1254_cY() {
  return {
    press: null,
    dragging: !1
  };
}

// ── FunctionDeclaration · Helper_1255_lY
export function Helper_1255_lY(e, t, n, r) {
  let i = e.press;
  if (i == null || i.id !== t) return null;
  let a = n - i.x,
    o = r - i.y,
    s = !1;
  return function (e, t, n) {
    return !e.moved && function (e, t) {
      return Math.hypot(e, t) >= 4;
    }(t, n);
  }(i, a, o) && (i.moved = !0, e.dragging = !0, s = !0), {
    dx: a,
    dy: o,
    drag_started: s
  };
}

// ── FunctionDeclaration · Helper_1256_uY
export function Helper_1256_uY(e, t) {
  return e.press == null || e.press.id !== t ? !1 : (e.press = null, e.dragging = !1, !0);
}

// ── FunctionDeclaration · Helper_1257_dY
export function Helper_1257_dY(e, t) {
  return e === t ? null : t;
}

// ── VariableDeclaration · Util_1258_fY, Util_1258_pY
export var Util_1258_fY = 2500,
  Util_1258_pY = 4500;

// ── VariableDeclaration · Util_1263_vY, Util_1263_yY
export var Util_1263_vY = 2e4,
  Util_1263_yY = [`s`, `m`, `l`];

// ── FunctionDeclaration · Helper_1264_bY
export function Helper_1264_bY() {
  return {
    w: document.documentElement.clientWidth,
    h: document.documentElement.clientHeight
  };
}

// ── VariableDeclaration · Util_1268_wY
export var Util_1268_wY = 6e4;

// ── VariableDeclaration · OverlayRgb_eX, OverlayRgb_tX
export var OverlayRgb_eX = {
    overlay: {
      position: `fixed`,
      inset: 0,
      background: `rgba(var(--sessionDae-overlay-rgb), 0.4)`,
      display: `flex`,
      alignItems: `center`,
      justifyContent: `center`,
      zIndex: 200
    },
    dialog: {
      background: DESIGN_TOKENS.surface_pearl,
      border: `none`,
      borderRadius: 14,
      width: 520,
      maxWidth: `90vw`,
      maxHeight: `70vh`,
      display: `flex`,
      flexDirection: `column`,
      overflow: `hidden`,
      outline: `none`,
      boxShadow: `0 4px 24px rgba(var(--sessionDae-overlay-rgb), 0.12)`
    },
    header: {
      padding: `12px 16px`,
      display: `flex`,
      justifyContent: `space-between`,
      alignItems: `center`,
      color: DESIGN_TOKENS.ink
    },
    close_btn: {
      background: `none`,
      border: `none`,
      color: DESIGN_TOKENS.ink_muted_48,
      cursor: `pointer`,
      fontSize: 16
    },
    path_bar: {
      display: `flex`,
      alignItems: `center`,
      gap: 8,
      padding: `8px 16px`,
      borderBottom: `1px solid ${DESIGN_TOKENS.hairline}`,
      background: DESIGN_TOKENS.canvas_parchment
    },
    up_btn: {
      padding: `2px 8px`,
      background: `rgba(var(--sessionDae-primary-rgb), 0.08)`,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 5,
      color: DESIGN_TOKENS.primary,
      fontSize: 12,
      fontWeight: 400,
      cursor: `pointer`
    },
    current_path: {
      flex: 1,
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 12,
      fontFamily: `'SF Mono', ui-monospace, monospace`,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      whiteSpace: `nowrap`
    },
    error: {
      padding: `8px 16px`,
      color: DESIGN_TOKENS.error,
      fontSize: 12,
      background: `rgba(var(--sessionDae-error-rgb), 0.04)`
    },
    list: {
      flex: 1,
      overflowY: `auto`,
      padding: `4px 0`,
      minHeight: 200,
      maxHeight: 360
    },
    item: {
      display: `flex`,
      alignItems: `center`,
      gap: 8,
      padding: `6px 16px`,
      cursor: `pointer`
    },
    item_selected: {
      background: DESIGN_TOKENS.canvas_parchment
    },
    folder_icon: {
      fontSize: 14
    },
    dir_name: {
      color: DESIGN_TOKENS.ink,
      fontSize: 13,
      fontFamily: `'SF Mono', ui-monospace, monospace`
    },
    empty: {
      padding: 24,
      textAlign: `center`,
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 13
    },
    footer: {
      padding: `12px 16px`,
      borderTop: `1px solid ${DESIGN_TOKENS.hairline}`
    },
    select_btn: {
      width: `100%`,
      padding: `8px 0`,
      background: DESIGN_TOKENS.primary,
      border: `none`,
      borderRadius: 9999,
      color: DESIGN_TOKENS.on_primary,
      fontSize: 13,
      fontWeight: 400,
      cursor: `pointer`
    }
  },
  OverlayRgb_tX = {
    overlay: {
      background: `rgba(var(--sessionDae-overlay-rgb), 0.5)`,
      flexDirection: `column`,
      alignItems: `stretch`,
      justifyContent: `flex-start`
    },
    dialog: {
      flex: 1,
      width: `100%`,
      maxWidth: `100%`,
      height: `100%`,
      maxHeight: `100%`,
      borderRadius: 0,
      boxShadow: `none`
    },
    list: {
      maxHeight: `none`
    },
    close_btn: {
      minHeight: 44,
      minWidth: 44
    },
    select_btn: {
      minHeight: 44
    }
  };

// ── FunctionDeclaration · Helper_1272_nX
export function Helper_1272_nX(e) {
  return typeof e?.model == `string` ? e.model.trim() : ``;
}

// ── VariableDeclaration · FileRetry
var FileRetry = {
  AGENT_RESOLVE_FAIL: `找不到 agent <name>：文件不存在且无缓存定义。请重新加载 agent 列表。`,
  EMPTY_DESCRIPTION: `Agent <name> 的 description 字段为空，无法用于 CLI。请编辑文件后重试。`,
  EMPTY_BODY: `Agent <name> 的 body 为空，无法用于 CLI。请编辑文件后重试。`,
  DESC_TOO_LARGE: `Agent <name> 的 description 超过 4KB。请精简。`,
  PROMPT_TOO_LARGE: `Agent <name> 的 body 超过 32KB，CLI 拒绝加载。请精简 prompt。`,
  MODEL_TOO_LARGE: `Agent <name> 的 model 字段过长。请检查 frontmatter。`,
  TOOLS_TOO_MANY: `Agent <name> 的 tools 列表超出限制。`,
  TOOL_NAME_TOO_LARGE: `Agent <name> 的 tools 列表超出限制。`,
  DEF_TOO_LARGE: `Agent <name> 序列化后超过 64KB。`
};

// ── FunctionDeclaration · Helper_1275_aX
export function Helper_1275_aX(e, t, n) {
  let r = FileRetry[e];
  return r ? t ? r.replace(/<name>/g, t) : r : n || `Agent error: ${e}`;
}

// ── VariableDeclaration · Util_1276_oX, Util_1276_sX
export var Util_1276_oX = 5,
  Util_1276_sX = 100;

// ── FunctionDeclaration · Helper_1277_cX
export function Helper_1277_cX(e) {
  let t = Helper_13_x(e);
  if (!t) return ``;
  let n = Math.max(t.lastIndexOf(`/`), t.lastIndexOf(`\\`));
  return n < 0 ? t : t.slice(n + 1) || t;
}

// ── FunctionDeclaration · Helper_1278_lX
export function Helper_1278_lX(e) {
  return (typeof e.lastActiveAt == `number` && Number.isFinite(e.lastActiveAt) && e.lastActiveAt > 0 ? e.lastActiveAt : 0) || (typeof e.createdAt == `number` && Number.isFinite(e.createdAt) ? e.createdAt : 0);
}

// ── FunctionDeclaration · Helper_1281_fX
export function Helper_1281_fX(e) {
  let t = e.find(e => e.is_current);
  if (t) return t.path;
  let n = e.find(e => !e.is_default);
  return n ? n.path : e[0]?.path ?? ``;
}

// ── FunctionDeclaration · Helper_1282_pX
export function Helper_1282_pX(e) {
  let t = Helper_13_x(e);
  if (!t) return ``;
  let n = Math.max(t.lastIndexOf(`/`), t.lastIndexOf(`\\`));
  return n < 0 ? `` : n === 0 ? `/` : n === 2 && t[1] === `:` ? t.slice(0, 3) : t.slice(0, n);
}

// ── FunctionDeclaration · Helper_1283_mX
export function Helper_1283_mX(e, t) {
  let n = (e || ``).trim(),
    r = (t || ``).trim();
  if (!n) return r;
  if (!r) return n;
  let i = n.includes(`\\`) && !n.includes(`/`) ? `\\` : `/`;
  return `${n.endsWith(`/`) || n.endsWith(`\\`) ? n.slice(0, -1) : n}${i}${r}`;
}

// ── FunctionDeclaration · Helper_1285_gX
export function Helper_1285_gX(e, t) {
  if (typeof e != `number` || !Number.isFinite(e) || e <= 0) return ``;
  let n = Math.max(0, t - e),
    r = 6e4,
    i = 60 * r;
  if (n < r) return `刚刚`;
  if (n < i) return `${Math.floor(n / r)} 分钟前`;
  if (n < 24 * i) return `${Math.floor(n / i)} 小时前`;
  if (n < 48 * i) return `昨天`;
  if (n < 168 * i) return `${Math.floor(n / (24 * i))} 天前`;
  let a = new Date(e),
    o = String(a.getMonth() + 1).padStart(2, `0`),
    s = String(a.getDate()).padStart(2, `0`);
  return `${a.getFullYear()}-${o}-${s}`;
}

// ── VariableDeclaration · Util_1291_CX
export var Util_1291_CX = {
  label: {
    display: `block`,
    color: DESIGN_TOKENS.ink_muted_48,
    fontSize: 12,
    fontWeight: 600,
    marginBottom: 6
  },
  select: {
    width: `100%`,
    height: 36,
    padding: `0 9px`,
    background: DESIGN_TOKENS.canvas_parchment,
    border: `1px solid ${DESIGN_TOKENS.hairline}`,
    borderRadius: 7,
    color: DESIGN_TOKENS.ink,
    fontSize: 13,
    outline: `none`
  },
  select_mobile: {
    fontSize: 16
  },
  hint: {
    display: `block`,
    color: DESIGN_TOKENS.faint,
    fontSize: 11,
    marginTop: 6,
    lineHeight: 1.5
  },
  warning_text: {
    display: `block`,
    color: DESIGN_TOKENS.warning,
    fontSize: 11,
    marginTop: 4
  },
  purple_text: {
    display: `block`,
    color: DESIGN_TOKENS.purple,
    fontSize: 11,
    marginTop: 4
  }
};

// ── 跨模块可变绑定的 setter（ESM 导出是实时绑定：其它模块通过 setter 赋值，读取导入的绑定即可看到新值）。
export function Set_Util_1017_iR(value) { Util_1017_iR = value; return value; }
export function Set_Util_1017_aR(value) { Util_1017_aR = value; return value; }
export function Set_Util_1171_uG(value) { Util_1171_uG = value; return value; }
export function Set_Util_1171_dG(value) { Util_1171_dG = value; return value; }
