// sessionDae/client/src/modules/workspace/part-1.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：workspace — 工作区与文件：工作区导航、文件树、文件预览（文本/图片/PDF/Office）、打开方式与上传。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { PurpleRgb_J } from "../shared/part-6.ts";
import { LoginFile_ } from "../auth/part-1.ts";
import { Attachment_ } from "../composer/part-1.ts";
import { Helper_1167_EW, Interrupt_ } from "../composer/part-5.ts";
import { FileDownloadView, Icon, Icon_532Icon, Icon_740Icon, Icons_739_Cw, SourceLine, WithCheckedView, WithNameView } from "../icons/part-1.ts";
import { Icons_864_hA, Icons_864_mA } from "../icons/part-2.ts";
import { WithLabel } from "../icons/part-3.ts";
import { OverlayRgb2 } from "../importer/part-1.ts";
import { ApiFetch, Helper_82_un } from "../nodes/part-1.ts";
import { SessionLogin_ } from "../nodes/part-2.ts";
import { SessionDelete_ } from "../sessions/part-1.ts";
import { Helper_379_n, Helper_385_c, Helper_386_l, UiPrefs_Cg, UiPrefs_e } from "../settings/part-1.ts";
import { Helper_105_pr, Helper_13_x, Helper_15_C, Helper_170_so, Helper_383_o, Helper_384_s, Helper_398_E, Helper_53_it, Helper_58_lt, Helper_60_dt, Helper_64_ht, Helper_65_gt, Helper_75_nn, IsValidUiPrefs_, NormalizeUiPrefVersion_, TaskContext_Et, TaskContext_en, Util_109_r, Util_404_u1 } from "../shared/part-1.ts";
import { Helper_511_y4, Helper_642_e7, Helper_643_t7 } from "../shared/part-2.ts";
import { Helper_705_cC, Helper_708_fC, Helper_711_hC, Util_706_lC, WithSize_ } from "../shared/part-3.ts";
import { Helper_1277_cX, Helper_1278_lX, OverlayRgb_eX, OverlayRgb_tX, Util_1276_oX, Util_1276_sX } from "../shared/part-4.ts";
import { GetSessionMapEntry_, Helper_89_wn } from "../store/part-1.ts";
import { BUBBLE_COLOR_TOKENS, Helper_362_ig, Helper_707_dC, Helper_729_lw, Transcript_361_gh, Transcript_724_ew, UI_THEME_TOKENS } from "../transcript/part-1.ts";
import { StopError_tG, Transcript_1164_CW } from "../transcript/part-4.ts";

// ── FunctionDeclaration · Helper_17_T
export function Helper_17_T(e, t) {
  let n = new Map();
  function r(e, t) {
    let r = Helper_13_x(e.workspace || ``);
    n.has(r) || n.set(r, {
      active: [],
      history: []
    }), n.get(r)[t].push(e);
  }
  return e.forEach(e => r(e, `active`)), t.forEach(e => r(e, `history`)), n;
}

// ── FunctionDeclaration · CopyPath_
async function CopyPath_(e) {
  return (await Helper_53_it(e)) ? `路径已复制` : e;
}

// ── VariableDeclaration · Workspace_59_ut
var Workspace_59_ut = /(?<![\w:/\\])(?:(?:[A-Za-z]:[\\/]|~[\\/]|\/(?:Users|home|root|private|tmp|opt|Volumes|mnt|workspaces?|app|data)\/)[^\s，。；、！？（）()<>“”"'\x60]+?\.[\w-]+(?:(?:#L|:)\d+(?::\d+)?)?|(?<![\p{L}\p{N}_.-])([\p{L}\p{N}_-][\p{L}\p{N}_.-]*\.[\w-]+))(?=$|[\s，。；、！？（）()<>“”"',;])/gu;

// ── FunctionDeclaration · Helper_61_ft
function Helper_61_ft(e, t, n, r) {
  function i(e) {
    if (e.includes(`.`)) {
      if (!/[\\/]/.test(e)) r?.add(e);else if (/^(?:file:\/\/\/|\/|~[\\/]|[a-z]:[\\/])/i.test(e)) {
        let r = Helper_58_lt(e, t);
        r && Helper_60_dt(n, r);
      }
    }
  }
  let a = e.replace(/\x60([^\x60\r\n]+)\x60/g, (e, t) => (i(t), ` `));
  for (let e of a.matchAll(Workspace_59_ut)) i(e[0]);
}

// ── FunctionDeclaration · Helper_62_pt
function Helper_62_pt(e, t) {
  let n = new Map();
  for (let r of e.split(/\n(?=(?:assistant|user)：)/)) r.startsWith(`assistant：`) && r.includes(`.`) && Helper_61_ft(r.slice(10), t, n);
  return n;
}

// ── FunctionDeclaration · Helper_63_mt
function Helper_63_mt(e, t, n, r) {
  let i = new Map(n),
    a = new Set();
  Helper_61_ft(e, t, i, a);
  for (let e of a) {
    let t = r(e);
    t && !i.has(e) && i.set(e, t);
  }
  return i;
}

// ── FunctionDeclaration · Helper_66_t
export function Helper_66_t() {
  let e = new Map(),
    t = new Map(),
    n = [],
    r = ``,
    i = [],
    a;
  return (o, s, c) => {
    if (n !== o || s !== r) {
      let c = n.length;
      (s !== r || o.length < c || !n.every((e, t) => Helper_65_gt(e, o[t]))) && (e.clear(), t.clear(), i = [], a = void 0, c = 0);
      for (let n = c; n < o.length; n++) {
        let r = o[n];
        if (r.kind === `user`) i = [], r.inheritedFiles && (a = r.inheritedFiles);else if (r.kind === `assistant` && !r.isStreaming && r.text.includes(`.`)) e.set(r.key, {
          text: r.text,
          turn: i,
          count: i.length,
          offset: n,
          inherited: a
        });else if (r.kind === `tool`) {
          let e = Helper_64_ht(r),
            a = e && Helper_58_lt(e, s);
          if (!a) continue;
          i.push(a);
          let o = a.slice(Math.max(a.lastIndexOf(`/`), a.lastIndexOf(`\\`)) + 1),
            c = t.get(o);
          c ? c.path !== a && c.conflict === 1 / 0 && (c.conflict = n) : t.set(o, {
            path: a,
            first: n,
            conflict: 1 / 0
          });
        }
      }
      n = o, r = s;
    }
    let l = new Map();
    for (let n of c ?? e.keys()) {
      let r = e.get(n);
      if (r) {
        if (!r.links) {
          let e = new Map();
          for (let t = 0; t < r.count; t++) Helper_60_dt(e, r.turn[t]);
          r.links = Helper_63_mt(r.text, s, e, e => {
            let n = t.get(e);
            return !n || n.first > r.offset ? r.inherited?.get(e) : n.conflict > r.offset ? n.path : null;
          });
        }
        r.links.size && l.set(n, r.links);
      }
    }
    return l;
  };
}

// ── FunctionDeclaration · Helper_67_vt
export function Helper_67_vt(e, t) {
  if (!e.includes(`.`)) return [e];
  let n = [],
    r = 0;
  for (let i of e.matchAll(Workspace_59_ut)) (!i[1] || t?.get(i[1])) && (n.push(e.slice(r, i.index), i[0]), r = i.index + i[0].length);
  return n.push(e.slice(r)), n;
}

// ── FunctionDeclaration · WorkspaceDirectory_
export function WorkspaceDirectory_(e, t, n) {
  let r = JSON.stringify(t.slice(-14e3)).replace(/#/g, `\\u0023`);
  return TaskContext_Et + (n ? function (e) {
    return `脚本生成 PDF 等文件时，在同一条 Bash 命令中明确使用工作区目录 .sessionDae-outputs/${e}/ 并在此保存文件。`;
  }(n) : ``) + `仅处理本轮提问。生成文件后按实际保存位置给出可点击的绝对路径；桌面不可写时保存到当前工作目录并说明，避免覆盖同名文件。
` + r + TaskContext_en + e;
}

// ── FunctionDeclaration · Helper_76_rn
export function Helper_76_rn(e, t) {
  if (e.kind !== `user` || !e.text.startsWith(TaskContext_Et)) return e;
  let n = {
      ...e,
      text: Helper_75_nn(e.text)
    },
    r = e.text.indexOf(TaskContext_en),
    i = e.text.indexOf(`
`),
    a;
  if (e.truncated || i < 0 || r <= i) return n;
  try {
    a = JSON.parse(e.text.slice(i + 1, r));
  } catch {
    return n;
  }
  return typeof a != `string` || a.length > 14e3 ? n : {
    ...n,
    inheritedFiles: Helper_62_pt(a, t)
  };
}

// ── FunctionDeclaration · Helper_97_ar
export function Helper_97_ar(e, t, n, r) {
  return t !== !1 && !!e?.workspace && !e.readOnly && e.cliBackendId !== `pi` && !e.id.startsWith(`happy-`) && (e.sideParentId === null || n && e.sideParentId === void 0) && e.status !== `error` && !r;
}

// ── FunctionDeclaration · Confirm_
export function Confirm_(e, t, n) {
  Helper_105_pr(t);
  let r = GetSessionMapEntry_(e);
  r?.live.ticket !== t || r.live.child || (n.includes(`未收到创建确认`) && Helper_111_yr(r.live, e, r.origin.workspace), Helper_89_wn(e, {
    ...r,
    error: n
  }));
}

// ── FunctionDeclaration · Helper_111_yr
export function Helper_111_yr(e, t, n) {
  let {
    ticket: r,
    send: i
  } = e;
  Util_109_r.set(r, {
    send: i,
    parent: t,
    workspace: n
  }), e.linked || setTimeout(() => Util_109_r.delete(r), 3e4), Util_109_r.size > 128 && Util_109_r.delete(Util_109_r.keys().next().value);
}

// ── FunctionDeclaration · Helper_112_br
export function Helper_112_br(e, t, n) {
  let r = Util_109_r.get(t);
  return !r || !e.sideParentId || r.parent === e.id || r.workspace !== e.workspace || e.readOnly || e.sideParentId && r.parent !== e.sideParentId ? !1 : (!r.deleting && n && (r.deleting = e.id, SessionDelete_(n, r.parent, e.id, !!e.sideParentId)), !0);
}

// ── FunctionDeclaration · Helper_116_wr
export function Helper_116_wr(e, t) {
  return e.sideParentId === null && t.sideParentId === e.id && !!e.workspace && e.workspace === t.workspace && [e, t].every(e => !e.readOnly && e.cliBackendId !== `pi` && e.status !== `stopped` && e.status !== `error`);
}

// ── FunctionDeclaration · Helper_292_wd
export async function Helper_292_wd(e) {
  try {
    let t = await ApiFetch(`/api/agents?workspace=${encodeURIComponent(e)}`);
    if (!t.ok) throw Error(`HTTP ${t.status}`);
    return {
      agents: Helper_170_so({
        agents: (await t.json()).agents || []
      }),
      error: !1
    };
  } catch {
    return {
      agents: [],
      error: !0
    };
  }
}

// ── FunctionDeclaration · DefaultUiPrefs_
export function DefaultUiPrefs_() {
  return {
    ui_version: UiPrefs_e,
    theme: Transcript_361_gh,
    sidebar: {
      collapsed: {
        active: !1,
        history: !1,
        agents: !0,
        teams: !1
      },
      width: UiPrefs_Cg,
      agent_order: [],
      view: `status`
    },
    workspace: {
      default_root: ``,
      recent: []
    },
    skill_bar: {
      order: [],
      texts: [],
      auto_hide: !1
    }
  };
}

// ── FunctionDeclaration · NormalizeUiPrefs_
export function NormalizeUiPrefs_(e) {
  var t;
  let n = DefaultUiPrefs_(),
    r = IsValidUiPrefs_(e?.sidebar) ? e.sidebar : n.sidebar,
    i = IsValidUiPrefs_(e?.workspace) ? e.workspace : n.workspace,
    a = IsValidUiPrefs_(e?.skill_bar) ? e.skill_bar : n.skill_bar ?? {
      order: []
    };
  return {
    ...e,
    ui_version: (t = e?.ui_version, NormalizeUiPrefVersion_(t) ? Math.floor(t) : UiPrefs_e),
    theme: Helper_362_ig(e?.theme) ? e.theme : Transcript_361_gh,
    sidebar: {
      ...r,
      width: Helper_379_n(r.width),
      collapsed: {
        ...n.sidebar.collapsed,
        ...(r.collapsed || {})
      },
      agent_order: Helper_383_o(r.agent_order),
      view: Helper_384_s(r.view)
    },
    workspace: {
      default_root: typeof i.default_root == `string` ? i.default_root : ``,
      recent: Helper_15_C(i.recent)
    },
    skill_bar: {
      order: Helper_385_c(a.order),
      texts: Helper_386_l(a.texts),
      auto_hide: a.auto_hide === !0
    }
  };
}

// ── FunctionDeclaration · Helper_639_w5
export function Helper_639_w5(e, t) {
  let n = (t || ``).trim().toLowerCase(),
    r = (e || []).filter(e => !n || e.name.toLowerCase().includes(n) || e.workspace.toLowerCase().includes(n)),
    i = new Map();
  for (let e of r) i.has(e.workspace) || i.set(e.workspace, []), i.get(e.workspace).push(e);
  let a = [];
  for (let [e, t] of i) t.sort((e, t) => t.updated_at - e.updated_at), a.push({
    workspace: e,
    sessions: t
  });
  return a.sort((e, t) => (t.sessions[0]?.updated_at || 0) - (e.sessions[0]?.updated_at || 0)), a;
}

// ── FunctionDeclaration · DirectoryImportView
export function DirectoryImportView({
  row: e,
  checked: t,
  status: n,
  disabled: r,
  on_toggle: i
}) {
  let a = r || e.already_imported || e.deleted;
  return jsxRuntime.jsxs(`div`, {
    style: {
      ...OverlayRgb2.row,
      ...(t ? OverlayRgb2.row_checked : {}),
      ...(a ? OverlayRgb2.row_locked : {})
    },
    onClick: () => {
      a || i();
    },
    role: `checkbox`,
    "aria-checked": t,
    "aria-disabled": a,
    tabIndex: a ? -1 : 0,
    onKeyDown: e => {
      a || (e.key === ` ` || e.key === `Enter`) && (e.preventDefault(), e.stopPropagation(), i());
    },
    children: [jsxRuntime.jsx(WithCheckedView, {
      checked: t || n === `ok`
    }), jsxRuntime.jsxs(`div`, {
      style: OverlayRgb2.row_main,
      children: [jsxRuntime.jsxs(`div`, {
        style: OverlayRgb2.row_name,
        children: [jsxRuntime.jsx(`span`, {
          style: OverlayRgb2.row_name_text,
          title: e.name,
          children: e.name
        }), e.already_imported && n !== `ok` && jsxRuntime.jsx(`span`, {
          style: OverlayRgb2.badge_done,
          children: `已导入`
        }), e.deleted && jsxRuntime.jsx(`span`, {
          style: OverlayRgb2.badge_done,
          children: `已删除`
        }), e.workspace_missing && jsxRuntime.jsx(`span`, {
          style: OverlayRgb2.badge_warn,
          children: `目录不存在`
        }), n === `pending` && jsxRuntime.jsx(`span`, {
          style: OverlayRgb2.badge_pending,
          children: `导入中`
        }), n === `ok` && jsxRuntime.jsx(`span`, {
          style: OverlayRgb2.badge_ok,
          children: `已导入`
        }), n === `error` && jsxRuntime.jsx(`span`, {
          style: OverlayRgb2.badge_error,
          children: `失败`
        })]
      }), jsxRuntime.jsxs(`div`, {
        style: OverlayRgb2.row_meta,
        title: Helper_643_t7(e.updated_at),
        children: [jsxRuntime.jsx(`span`, {
          children: Helper_642_e7(e.updated_at)
        }), jsxRuntime.jsx(`span`, {
          style: OverlayRgb2.meta_sep
        }), jsxRuntime.jsx(`span`, {
          className: `mono`,
          style: OverlayRgb2.row_id,
          children: e.id.slice(0, 8)
        })]
      })]
    })]
  });
}

// ── FunctionDeclaration · FilePreview
export function FilePreview({
  agent: e,
  on_click: t,
  on_preview: n,
  dragging: r,
  drop_indicator: i,
  on_drag_start: a,
  on_drag_over: o,
  on_drop: s,
  on_drag_end: c
}) {
  return jsxRuntime.jsxs(`div`, {
    style: PurpleRgb_J.agent_card_wrapper,
    children: [i === `before` && jsxRuntime.jsx(`div`, {
      style: PurpleRgb_J.drop_line
    }), jsxRuntime.jsxs(`div`, {
      className: `sessionDae-card`,
      style: {
        ...PurpleRgb_J.agent_card,
        opacity: r ? .4 : 1,
        cursor: r ? `grabbing` : `grab`
      },
      draggable: !0,
      onClick: () => t(e),
      onDragStart: t => a(t, e.name),
      onDragOver: t => o(t, e.name),
      onDrop: t => s(t, e.name),
      onDragEnd: c,
      children: [jsxRuntime.jsxs(`div`, {
        style: PurpleRgb_J.agent_card_header,
        children: [jsxRuntime.jsx(`div`, {
          style: PurpleRgb_J.agent_name,
          children: e.name
        }), jsxRuntime.jsx(`button`, {
          style: PurpleRgb_J.agent_preview_btn,
          className: `sessionDae-btn`,
          draggable: !1,
          title: `预览 agent 文件定义`,
          "aria-label": `preview ${e.name} definition`,
          onClick: t => {
            t.stopPropagation(), t.preventDefault(), n(e);
          },
          children: `预览`
        })]
      }), e.description && jsxRuntime.jsx(`div`, {
        style: PurpleRgb_J.agent_desc,
        children: e.description
      }), e.model && jsxRuntime.jsx(`div`, {
        style: PurpleRgb_J.agent_model,
        children: e.model
      })]
    }), i === `after` && jsxRuntime.jsx(`div`, {
      style: PurpleRgb_J.drop_line
    })]
  });
}

// ── FunctionDeclaration · PreviewCodeView
function PreviewCodeView({
  source: e,
  label: t
}) {
  let [n, r] = React.useState(``);
  return React.useEffect(() => {
    if (!n) return;
    let e = setTimeout(() => r(``), 1800);
    return () => clearTimeout(e);
  }, [n]), jsxRuntime.jsxs(`section`, {
    className: `sessionDae-preview-code`,
    children: [jsxRuntime.jsxs(`div`, {
      children: [jsxRuntime.jsx(`b`, {
        children: t
      }), jsxRuntime.jsxs(`button`, {
        type: `button`,
        className: `sessionDae-tool`,
        "aria-label": `复制代码`,
        title: `复制代码`,
        onClick: async () => r((await Helper_53_it(e)) ? `已复制` : `复制失败`),
        children: [jsxRuntime.jsx(`span`, {
          "aria-live": `polite`,
          children: n
        }), jsxRuntime.jsx(WithNameView, {
          name: n === `已复制` ? `check` : `copy`,
          size: 15
        })]
      })]
    }), jsxRuntime.jsx(`pre`, {
      tabIndex: 0,
      children: jsxRuntime.jsx(SourceLine, {
        source: e
      })
    })]
  });
}

// ── FunctionDeclaration · PreviewBody
function PreviewBody({
  target: e,
  close: t
}) {
  let n = React.useRef(null),
    [r, i] = React.useState(),
    [a, o] = React.useState(!1),
    s = `entry` in e ? e.entry : null,
    c = s?.display_name ?? (`label` in e ? e.label : ``),
    l = `entry` in e ? Helper_708_fC(e.session, e.entry.id) : ``,
    d = s ? Helper_707_dC(s) : `code`;
  return React.useEffect(() => {
    let e = n.current;
    return e.showModal(), () => e.close();
  }, []), React.useEffect(() => {
    if (d !== `text`) return;
    let e = new AbortController(),
      {
        signal: t
      } = e;
    return ApiFetch(l, {
      signal: t,
      cache: `no-store`
    }).then(Attachment_).then(e => {
      t.aborted || i(e);
    }).catch(() => {
      t.aborted || o(!0);
    }), () => e.abort();
  }, [d, l]), Util_706_lC.createPortal(jsxRuntime.jsxs(`dialog`, {
    ref: n,
    className: `sessionDae-file-viewer`,
    "aria-label": `文件预览`,
    onClose: e => {
      e.currentTarget.open || t();
    },
    onKeyDown: e => e.stopPropagation(),
    onClick: e => e.stopPropagation(),
    children: [jsxRuntime.jsxs(`header`, {
      children: [jsxRuntime.jsx(`strong`, {
        title: c,
        children: c
      }), r?.truncated && jsxRuntime.jsx(`small`, {
        children: `仅预览前 128 KB`
      }), jsxRuntime.jsx(`button`, {
        className: `sessionDae-tool`,
        type: `button`,
        "aria-label": `关闭预览`,
        title: `关闭预览`,
        onClick: () => n.current?.close(),
        children: jsxRuntime.jsx(WithNameView, {
          name: `x`
        })
      })]
    }), jsxRuntime.jsx(`div`, {
      className: `sessionDae-preview-body`,
      children: a ? jsxRuntime.jsx(`div`, {
        role: `alert`,
        children: `无法读取附件，请检查连接或确认文件仍在会话中。`
      }) : `code` in e ? jsxRuntime.jsx(PreviewCodeView, {
        source: e.code,
        label: e.label
      }) : d === `image` ? jsxRuntime.jsx(`img`, {
        alt: c,
        src: Helper_82_un(l),
        onError: () => o(!0)
      }) : d === `info` ? jsxRuntime.jsxs(`div`, {
        className: `sessionDae-preview-info`,
        children: [jsxRuntime.jsx(WithNameView, {
          name: `file`,
          size: 40
        }), jsxRuntime.jsx(`b`, {
          children: c
        }), jsxRuntime.jsxs(`small`, {
          children: [s?.content_type || `二进制文件`, ` · `, Helper_711_hC(e.entry.size)]
        }), `此格式仅显示文件信息`]
      }) : r ? jsxRuntime.jsx(PreviewCodeView, {
        source: r.text,
        label: c.includes(`.`) ? c.split(`.`).pop().toUpperCase() : `Text`
      }) : jsxRuntime.jsx(`span`, {
        role: `status`,
        children: `正在读取…`
      })
    })]
  }), document.body);
}

// ── FunctionDeclaration · FileOpenView
export function FileOpenView({
  target: e,
  children: t,
  className: n
}) {
  let [r, i] = React.useState(!1),
    a = `entry` in e ? `预览 ` + e.entry.display_name : `全屏查看`;
  return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`button`, {
      className: n ?? `sessionDae-file-open`,
      type: `button`,
      "aria-label": a,
      title: a,
      "aria-haspopup": `dialog`,
      onClick: e => {
        e.stopPropagation(), i(!0);
      },
      children: t ?? jsxRuntime.jsx(WithNameView, {
        name: `expand`,
        size: 15
      })
    }), r && jsxRuntime.jsx(PreviewBody, {
      target: e,
      close: () => i(!1)
    })]
  });
}

// ── VariableDeclaration · WorkspaceFile_rw, WorkspaceFile_iw, WorkspaceFile_aw, WorkspaceFile_ow
export var WorkspaceFile_rw = 262144,
  WorkspaceFile_iw = `文件校验失败，请刷新后再试`,
  WorkspaceFile_aw = `文件已更新，请刷新后查看新版本`,
  WorkspaceFile_ow = class extends Error {
    constructor() {
      super(`当前节点未提供工作区文件预览，请更新节点服务`);
    }
  };

// ── FunctionDeclaration · Helper_730_uw
async function Helper_730_uw(e, t = {}) {
  let n = await SessionLogin_(`/api/workspace-files?` + new URLSearchParams({
    session_id: e
  }), t, !0);
  if (!Array.isArray(n?.files) || !n.files.every(t => Helper_729_lw(t, e))) throw Error(WorkspaceFile_iw);
  return {
    files: n.files,
    localOpen: n.localOpen === !0
  };
}

// ── FunctionDeclaration · Helper_731_dw
export function Helper_731_dw(e, t, n, r, i = Helper_730_uw) {
  if (!t) {
    r();
    return;
  }
  if (!n) return;
  let a = new AbortController(),
    {
      signal: o
    } = a;
  return i(e, {
    signal: o
  }).then(e => {
    o.aborted || r(e);
  }, e => {
    o.aborted || r(void 0, e);
  }), () => a.abort();
}

// ── FunctionDeclaration · Helper_732_fw
export async function Helper_732_fw(e, t, n = {}) {
  let r = Util_404_u1.create(),
    i = 0;
  do {
    let a = Math.min(WorkspaceFile_rw, e.size - i),
      o = await SessionLogin_(`/api/workspace-files/chunk?` + new URLSearchParams({
        session_id: e.sessionId,
        id: e.id,
        version: e.version,
        offset: String(i),
        length: String(a || 1)
      }), n),
      s;
    if (n.signal?.throwIfAborted(), o?.version !== e.version) throw Error(WorkspaceFile_aw);
    if (o.total !== e.size || o.offset !== i || typeof o.b64 != `string` || o.b64.length !== Math.ceil(a / 3) * 4) throw Error(WorkspaceFile_iw);
    try {
      s = atob(o.b64);
    } catch {
      throw Error(WorkspaceFile_iw);
    }
    if (s.length !== a) throw Error(WorkspaceFile_iw);
    let c = new Uint8Array(a);
    for (let e = 0; e < a; e++) c[e] = s.charCodeAt(e);
    r.update(c), await t(c), i += a, n.onProgress?.(i, e.size);
  } while (i < e.size);
  if (n.signal?.throwIfAborted(), Helper_398_E(r.digest()) !== e.sha256) throw Error(WorkspaceFile_iw);
}

// ── FunctionDeclaration · FileDownload_
async function FileDownload_(e, t = {}) {
  if (e.size > 20971520) throw Error(`文件较大，请下载后查看`);
  let n = new Uint8Array(e.size),
    r = 0;
  return await Helper_732_fw(e, async e => {
    n.set(e, r), r += e.length;
  }, t), n;
}

// ── FunctionDeclaration · FileDelete_
async function FileDelete_(e, t, n = {}) {
  if (t) {
    let {
      files: t
    } = await Helper_730_uw(e.sessionId, n);
    n.signal?.throwIfAborted();
    let r = t.find(t => t.id === e.id);
    if (!r) throw Error(`源文件已移动、删除或不再可访问`);
    e = r;
  }
  let r = e.size > 20971520 || Transcript_724_ew[e.mime].renderer === `info` ? void 0 : await FileDownload_(e, n);
  return {
    file: e,
    bytes: r
  };
}

// ── FunctionDeclaration · Helper_735_hw
function Helper_735_hw(e, t) {
  function n(t) {
    if (t <= 0) return 0;
    let n = 0;
    for (; t < e.length && n < 3 && (e[t] & 192) == 128;) t++, n++;
    return t;
  }
  return new TextDecoder(`utf-8`, {
    ignoreBOM: t > 0
  }).decode(e.subarray(n(t * WorkspaceFile_rw), n((t + 1) * WorkspaceFile_rw)));
}

// ── VariableDeclaration · FilePreview_w, FilePreview_vw, FilePreview_yw
export var FilePreview_w = {
    text: function ({
      bytes: e
    }) {
      let [t, n] = React.useState(0),
        r = Math.ceil(e.length / WorkspaceFile_rw),
        i = Math.min(t, Math.max(r - 1, 0)),
        a = React.useMemo(() => Helper_735_hw(e, i), [e, i]);
      return e.length ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
        children: [r > 1 && jsxRuntime.jsxs(`div`, {
          className: `file-pagination`,
          children: [jsxRuntime.jsx(`button`, {
            type: `button`,
            disabled: !i,
            onClick: () => n(i - 1),
            children: `上一页`
          }), `第 `, i + 1, ` / `, r, ` 页`, jsxRuntime.jsx(`button`, {
            type: `button`,
            disabled: i + 1 >= r,
            onClick: () => n(i + 1),
            children: `下一页`
          })]
        }), jsxRuntime.jsx(`pre`, {
          className: `file-text`,
          tabIndex: 0,
          style: {
            fontFamily: UI_THEME_TOKENS.fontFamilyMono
          },
          children: a
        }, t)]
      }) : jsxRuntime.jsx(`div`, {
        className: `file-feedback`,
        children: `文件为空`
      });
    },
    pdf: React.lazy(async () => {
      let {
        WorkspacePdfPreview: e
      } = await import(`../workspace/pdf-preview.ts`);
      return {
        default: e
      };
    }),
    code: function ({
      bytes: e,
      label: t
    }) {
      let n = React.useMemo(() => new TextDecoder(`utf-8`).decode(e), [e]);
      return e.length ? jsxRuntime.jsx(PreviewCodeView, {
        source: n,
        label: t
      }) : jsxRuntime.jsx(`div`, {
        className: `file-feedback`,
        children: `文件为空`
      });
    },
    image: PreviewMediaView,
    audio: PreviewMediaView,
    video: PreviewMediaView,
    office: React.lazy(async () => {
      let {
        default: e
      } = await import(`../workspace/office-content.ts`);
      return {
        default: e
      };
    })
  },
  FilePreview_vw = class extends React.Component {
    state = {
      has_error_: !1,
      error_message_: ``
    };
    static getDerivedStateFromError(e) {
      return {
        has_error_: !0,
        error_message_: e.message || `预览加载失败`
      };
    }
    componentDidCatch(e, t) {
      console.error(`[WorkspacePreviewErrorBoundary]`, e, t.componentStack);
    }
    render() {
      return this.state.has_error_ ? this.props.fallback : this.props.children;
    }
  },
  FilePreview_yw = React.createContext(null);

// ── FunctionDeclaration · OutputList
export function OutputList({
  replyKey: e
}) {
  let t = React.useContext(Icons_739_Cw),
    n = t?.problem;
  if (n?.replyKey === e) return jsxRuntime.jsx(`div`, {
    className: `sessionDae-output-list`,
    role: `status`,
    children: jsxRuntime.jsxs(`div`, {
      className: `sessionDae-output-row`,
      children: [jsxRuntime.jsx(`span`, {
        className: `output-label`,
        children: n.message
      }), jsxRuntime.jsx(`button`, {
        type: `button`,
        onClick: n.retry,
        children: `重试`
      })]
    })
  });
  let r = t?.rows.get(e);
  return !t || !r?.length ? null : jsxRuntime.jsx(`div`, {
    className: `sessionDae-output-list`,
    children: r.map(e => jsxRuntime.jsxs(`div`, {
      className: `sessionDae-output-row`,
      children: [jsxRuntime.jsxs(`button`, {
        className: `output-open`,
        title: `预览 ` + e.path,
        onClick: () => t.open(e),
        type: `button`,
        children: [jsxRuntime.jsx(`span`, {
          className: `output-type`,
          children: Transcript_724_ew[e.mime].label
        }), jsxRuntime.jsxs(`span`, {
          className: `output-label`,
          children: [jsxRuntime.jsx(`strong`, {
            children: e.name
          }), jsxRuntime.jsxs(`small`, {
            children: [t.local ? `本机` : `节点工作区`, ` · `, WithSize_(e), r.some(t => t.id !== e.id && t.name === e.name) && ` · ` + e.path]
          })]
        })]
      }), jsxRuntime.jsx(FileDownloadView, {
        file: e
      }, e.version)]
    }, e.id))
  });
}

// ── FunctionDeclaration · FilePreview2
export function FilePreview2({
  selection: e,
  dismiss: t
}) {
  let n = React.useRef(null),
    r = React.useRef(t);
  r.current = t;
  let i = React.useRef(null),
    a = () => i.current?.close();
  return React.useLayoutEffect(() => {
    let e = document.activeElement,
      t = Helper_705_cC(window, () => r.current());
    i.current = t, n.current?.focus({
      preventScroll: !0
    });
    let o = e => {
      e.key === `Escape` && !e.isComposing && (e.preventDefault(), e.stopPropagation(), a());
    };
    return window.addEventListener(`keydown`, o, !0), () => {
      window.removeEventListener(`keydown`, o, !0), i.current = null, t.dispose(), e instanceof HTMLElement && e.isConnected && e.focus({
        preventScroll: !0
      });
    };
  }, []), Util_706_lC.createPortal(jsxRuntime.jsx(`aside`, {
    className: `sessionDae-file-preview`,
    "aria-label": `文件预览`,
    onClick: e => e.stopPropagation(),
    onKeyDown: e => e.stopPropagation(),
    style: {
      background: UI_THEME_TOKENS.canvasBackdrop,
      color: UI_THEME_TOKENS.foreground,
      fontFamily: UI_THEME_TOKENS.fontFamilyUi
    },
    children: jsxRuntime.jsx(WorkspaceFileView, {
      selection: e,
      back: jsxRuntime.jsxs(`button`, {
        type: `button`,
        ref: n,
        onClick: a,
        children: [jsxRuntime.jsx(Icon, {
          name: `chevron-left`
        }), e.side ? `返回 btw` : `返回会话`]
      }),
      close: jsxRuntime.jsx(`button`, {
        type: `button`,
        "aria-label": `关闭预览`,
        onClick: a,
        children: jsxRuntime.jsx(Icon, {
          name: `close`
        })
      })
    }, e.file.id + e.file.version)
  }), document.body);
}

// ── FunctionDeclaration · WorkspaceFileView
function WorkspaceFileView({
  selection: e,
  back: t,
  close: n
}) {
  let [r, i] = React.useState(0),
    [a, o] = React.useState(),
    s = React.useRef(null),
    c = React.useRef(0),
    [l, d] = React.useState(0),
    [f, m] = React.useState(``),
    [h, g] = React.useState(``),
    _ = a?.file,
    v = a?.bytes,
    y = Transcript_724_ew[(_ ?? e.file).mime],
    b = y.renderer === `info` ? null : FilePreview_w[y.renderer];
  React.useEffect(() => {
    let t = new AbortController(),
      n = ++c.current;
    s.current = t;
    let {
      signal: i
    } = t;
    return FileDelete_(e.file, r > 0, {
      signal: i,
      onProgress: (e, t) => {
        !i.aborted && n === c.current && d(Math.floor(e * 100 / Math.max(t, 1)));
      }
    }).then(e => {
      !i.aborted && n === c.current && o(e);
    }).catch(e => {
      !i.aborted && n === c.current && m(e.message);
    }), () => t.abort();
  }, [e.file, r]);
  let x = () => {
    s.current?.abort(), ++c.current, o(void 0), d(0), m(``), g(``), i(e => e + 1);
  };
  return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsxs(`div`, {
      className: `file-heading`,
      children: [t, jsxRuntime.jsx(`strong`, {
        title: _?.path,
        children: _?.name ?? (f ? `文件不可用` : `正在读取文件…`)
      }), _ && !f && jsxRuntime.jsx(FileDownloadView, {
        file: _,
        bytes: v
      }, _.version), n]
    }), jsxRuntime.jsxs(`div`, {
      className: `file-location`,
      children: [_ && jsxRuntime.jsxs(jsxRuntime.Fragment, {
        children: [jsxRuntime.jsxs(`span`, {
          title: _.path,
          children: [e.local ? `本机` : `节点工作区`, ` · `, WithSize_(_)]
        }), jsxRuntime.jsxs(`button`, {
          type: `button`,
          onClick: async function () {
            let e = s.current?.signal;
            if (!_ || !e || e.aborted) return;
            let t = await CopyPath_(_.path);
            e.aborted || g(t);
          },
          title: _.path,
          children: [jsxRuntime.jsx(Icon, {
            name: `copy`,
            size: 14
          }), `复制路径`]
        })]
      }), jsxRuntime.jsx(`button`, {
        type: `button`,
        onClick: x,
        "aria-label": `刷新文件`,
        title: `刷新文件`,
        children: jsxRuntime.jsx(Icon, {
          name: `refresh`,
          size: 15
        })
      })]
    }), h && jsxRuntime.jsx(`div`, {
      className: `file-notice`,
      role: `status`,
      children: h
    }), f ? jsxRuntime.jsxs(`div`, {
      className: `file-feedback`,
      role: `alert`,
      children: [f, jsxRuntime.jsx(`button`, {
        onClick: x,
        type: `button`,
        children: `重试`
      })]
    }) : _ && _.size > 20971520 ? jsxRuntime.jsx(`div`, {
      className: `file-feedback`,
      children: `文件较大，请下载后查看`
    }) : _ && y.renderer === `info` ? jsxRuntime.jsx(PreviewInfoView, {
      file: _
    }) : !_ || !v ? jsxRuntime.jsxs(`div`, {
      className: `file-feedback`,
      role: `status`,
      children: [`正在读取文件… `, l, `%`]
    }) : b ? jsxRuntime.jsx(FilePreview_vw, {
      fallback: jsxRuntime.jsxs(`div`, {
        className: `file-feedback`,
        role: `alert`,
        children: [`预览加载失败，请下载原文件查看`, jsxRuntime.jsx(`button`, {
          type: `button`,
          onClick: x,
          children: `重试预览`
        }), jsxRuntime.jsx(FileDownloadView, {
          file: _,
          bytes: v
        }), n]
      }),
      children: jsxRuntime.jsx(React.Suspense, {
        fallback: jsxRuntime.jsxs(`div`, {
          className: `file-feedback`,
          children: [`正在打开 `, y.label, `…`]
        }),
        children: jsxRuntime.jsx(b, {
          bytes: v,
          file: _,
          label: y.label
        })
      })
    }) : jsxRuntime.jsx(`div`, {
      className: `file-feedback`,
      children: `此格式暂不支持预览，请下载原文件查看`
    })]
  });
}

// ── FunctionDeclaration · PreviewMediaView
function PreviewMediaView({
  bytes: e,
  file: t
}) {
  let [n, r] = React.useState(``);
  return React.useEffect(() => {
    let n = URL.createObjectURL(new Blob([e], {
      type: t.mime
    }));
    return r(n), () => URL.revokeObjectURL(n);
  }, [e, t.mime]), n ? t.mime.startsWith(`image/`) ? jsxRuntime.jsx(`div`, {
    className: `sessionDae-preview-media`,
    children: jsxRuntime.jsx(`img`, {
      alt: t.name,
      src: n
    })
  }) : t.mime.startsWith(`audio/`) ? jsxRuntime.jsx(`div`, {
    className: `sessionDae-preview-media`,
    children: jsxRuntime.jsx(`audio`, {
      controls: !0,
      src: n
    })
  }) : jsxRuntime.jsx(`div`, {
    className: `sessionDae-preview-media`,
    children: jsxRuntime.jsx(`video`, {
      controls: !0,
      src: n
    })
  }) : null;
}

// ── FunctionDeclaration · PreviewInfoView
function PreviewInfoView({
  file: e
}) {
  return jsxRuntime.jsxs(`div`, {
    className: `file-feedback sessionDae-preview-info`,
    children: [jsxRuntime.jsx(WithNameView, {
      name: `file`,
      size: 40
    }), jsxRuntime.jsx(`b`, {
      children: e.name
    }), jsxRuntime.jsxs(`small`, {
      children: [e.mime, ` · `, WithSize_(e)]
    }), jsxRuntime.jsx(`span`, {
      children: `此格式暂不支持在线预览，请下载后查看`
    })]
  });
}

// ── FunctionDeclaration · FilePreview3
export function FilePreview3({
  path: e,
  children: t,
  source: n
}) {
  let r = Helper_58_lt(e, React.useContext(Icons_864_mA), React.useContext(Icons_864_hA), n),
    [i, a] = React.useState(``),
    [o, s] = React.useState(!1),
    {
      local: c,
      preview: l,
      problem: d
    } = Icon_740Icon(r),
    [f, m] = React.useState(!1),
    h = React.useRef(!0);
  React.useEffect(() => () => {
    h.current = !1;
  }, []);
  let g = !c && !l && d;
  if (!r) return jsxRuntime.jsx(jsxRuntime.Fragment, {
    children: t
  });
  let _ = r;
  async function v() {
    m(!1);
    let e = await CopyPath_(_);
    h.current && a(e);
  }
  return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`button`, {
      type: `button`,
      disabled: o,
      title: (c ? `用默认应用打开 ` : l || g ? `预览文件 ` : `复制远程路径 `) + r,
      onClick: async function () {
        if (g) a(``), m(!0);else {
          if (!c) return l ? l() : v();
          s(!0), a(``);
          try {
            let e = await ApiFetch(`/api/local-document`, {
              method: `POST`,
              headers: {
                "Content-Type": `application/json`,
                "X-SessionDae-Open": `document`
              },
              body: JSON.stringify({
                path: _
              }),
              redirect: `error`,
              signal: AbortSignal.timeout(15e3)
            });
            e.status !== 204 && a(LoginFile_(e.status, e.headers.get(`content-type`), _));
          } catch {
            a(`未能确认打开结果`);
          } finally {
            h.current && s(!1);
          }
        }
      },
      style: {
        font: `inherit`,
        color: l && !c ? BUBBLE_COLOR_TOKENS.userAccent : `inherit`,
        padding: 0,
        border: 0,
        background: `none`,
        cursor: `pointer`,
        textDecoration: `underline`,
        textUnderlineOffset: 3,
        overflowWrap: `anywhere`,
        textAlign: `left`
      },
      children: t
    }), f && g && jsxRuntime.jsxs(`span`, {
      role: `status`,
      children: [` `, g.message, ` `, jsxRuntime.jsx(`button`, {
        type: `button`,
        onClick: g.retry,
        children: `重试`
      }), jsxRuntime.jsx(`button`, {
        type: `button`,
        onClick: v,
        children: `复制路径`
      })]
    }), i && jsxRuntime.jsxs(`span`, {
      role: `status`,
      children: [` `, i, ` `, c && i !== `路径已复制` && jsxRuntime.jsx(`button`, {
        type: `button`,
        onClick: v,
        children: `复制路径`
      }), c && l && i !== `路径已复制` && jsxRuntime.jsx(`button`, {
        type: `button`,
        onClick: function () {
          a(``), l?.();
        },
        children: `预览文件`
      })]
    })]
  });
}

// ── FunctionDeclaration · SessionModelView
export function SessionModelView({
  todos: e,
  agents: t,
  context: n,
  session: r,
  on_collapse: i,
  mode: a = `docked`
}) {
  return jsxRuntime.jsxs(`aside`, {
    style: a === `overlay` ? {
      ...StopError_tG.root,
      ...StopError_tG.overlay
    } : StopError_tG.root,
    "aria-label": `会话检查器`,
    children: [jsxRuntime.jsxs(`div`, {
      style: StopError_tG.header,
      children: [jsxRuntime.jsx(`span`, {
        style: StopError_tG.title,
        children: `会话检查器`
      }), jsxRuntime.jsx(`button`, {
        type: `button`,
        style: StopError_tG.collapse,
        className: `sessionDae-btn`,
        onClick: i,
        "aria-label": `收起会话检查器`,
        title: `收起会话检查器`,
        children: jsxRuntime.jsx(Icon, {
          name: `chevron-right`,
          size: 12
        })
      })]
    }), jsxRuntime.jsxs(`div`, {
      style: StopError_tG.scroll,
      children: [jsxRuntime.jsx(Transcript_1164_CW, {
        todos: e
      }), jsxRuntime.jsx(`div`, {
        style: StopError_tG.section_title,
        children: `智能体`
      }), t.length === 0 ? jsxRuntime.jsx(`div`, {
        style: StopError_tG.empty,
        children: `暂无智能体`
      }) : jsxRuntime.jsx(`div`, {
        style: StopError_tG.list,
        children: t.map(e => jsxRuntime.jsxs(`div`, {
          style: StopError_tG.agent_row,
          children: [jsxRuntime.jsx(`span`, {
            style: {
              ...StopError_tG.agent_dot,
              background: Helper_1167_EW(e.status)
            }
          }), jsxRuntime.jsxs(`div`, {
            style: StopError_tG.agent_body,
            children: [jsxRuntime.jsxs(`div`, {
              style: StopError_tG.agent_head,
              children: [jsxRuntime.jsx(`span`, {
                style: StopError_tG.agent_label,
                children: e.label
              }), jsxRuntime.jsx(`span`, {
                style: {
                  ...StopError_tG.agent_status,
                  color: Helper_1167_EW(e.status)
                },
                children: Interrupt_(e.status)
              })]
            }), e.description === `` ? null : jsxRuntime.jsx(`div`, {
              style: StopError_tG.agent_desc,
              title: e.description,
              children: e.description
            })]
          })]
        }, e.agent_id))
      }), jsxRuntime.jsx(`div`, {
        style: StopError_tG.section_title,
        children: `上下文`
      }), n == null ? jsxRuntime.jsx(`div`, {
        style: StopError_tG.empty,
        children: `暂无上下文数据`
      }) : jsxRuntime.jsxs(`div`, {
        style: StopError_tG.list,
        children: [jsxRuntime.jsx(WithLabel, {
          label: `已用`,
          value: n.used_label
        }), jsxRuntime.jsx(WithLabel, {
          label: `占比`,
          value: n.percent_label,
          accent: !0
        }), n.cache_label == null ? null : jsxRuntime.jsx(WithLabel, {
          label: `缓存`,
          value: n.cache_label
        }), jsxRuntime.jsx(WithLabel, {
          label: `输入累计`,
          value: n.up_label
        }), jsxRuntime.jsx(WithLabel, {
          label: `输出累计`,
          value: n.down_label
        })]
      }), jsxRuntime.jsx(`div`, {
        style: StopError_tG.section_title,
        children: `会话`
      }), r == null ? jsxRuntime.jsx(`div`, {
        style: StopError_tG.empty,
        children: `暂无会话信息`
      }) : jsxRuntime.jsxs(`div`, {
        style: StopError_tG.list,
        children: [jsxRuntime.jsx(WithLabel, {
          label: `名称`,
          value: r.name
        }), jsxRuntime.jsx(WithLabel, {
          label: `工作区`,
          value: r.workspace,
          title: r.workspace
        }), jsxRuntime.jsx(WithLabel, {
          label: `状态`,
          value: r.status_label
        }), jsxRuntime.jsx(WithLabel, {
          label: `模型`,
          value: r.model
        })]
      })]
    })]
  });
}

// ── FunctionDeclaration · WorkspaceNav_
export function WorkspaceNav_() {
  return document.querySelector(`.sessionDae-desktop>.sessionDae-workspace-nav`)?.offsetWidth;
}

// ── FunctionDeclaration · WorkspaceNav_2
export function WorkspaceNav_2(e) {
  let t = document.querySelector(`.sessionDae-desktop>.sessionDae-workspace-nav`);
  if (!t) return () => {};
  let n = new ResizeObserver(e);
  return n.observe(t), () => n.disconnect();
}

// ── FunctionDeclaration · WithInitialPathView
export function WithInitialPathView({
  initial_path: e,
  title: t = `Select Directory`,
  on_select: n,
  on_close: r
}) {
  let [i, a] = React.useState(``),
    [o, s] = React.useState(null),
    [c, l] = React.useState([]),
    [d, f] = React.useState(!1),
    [m, h] = React.useState(``),
    [g, _] = React.useState(-1),
    v = Icon_532Icon(),
    y = React.useCallback(async e => {
      f(!0), h(``);
      try {
        let t = await (await ApiFetch(`/api/browse-dir${e ? `?path=${encodeURIComponent(e)}` : ``}`)).json();
        if (`error` in t) {
          h(t.error);
          return;
        }
        a(t.current), s(t.parent), l(t.dirs), _(-1);
      } catch {
        h(`Failed to browse directory`);
      } finally {
        f(!1);
      }
    }, []);
  return React.useEffect(() => {
    y(e || void 0);
  }, [y, e]), jsxRuntime.jsx(`div`, {
    style: v ? {
      ...OverlayRgb_eX.overlay,
      ...OverlayRgb_tX.overlay
    } : OverlayRgb_eX.overlay,
    onClick: r,
    children: jsxRuntime.jsxs(`div`, {
      style: v ? {
        ...OverlayRgb_eX.dialog,
        ...OverlayRgb_tX.dialog
      } : OverlayRgb_eX.dialog,
      onClick: e => e.stopPropagation(),
      onKeyDown: function (e) {
        e.key === `Escape` ? r() : e.key === `ArrowDown` ? (e.preventDefault(), _(e => Math.min(e + 1, c.length - 1))) : e.key === `ArrowUp` ? (e.preventDefault(), _(e => Math.max(e - 1, -1))) : e.key === `Enter` ? (e.preventDefault(), g >= 0 && c[g] ? y(c[g].path) : n(i)) : e.key === `Backspace` && o && y(o);
      },
      tabIndex: 0,
      children: [jsxRuntime.jsxs(`div`, {
        style: OverlayRgb_eX.header,
        children: [jsxRuntime.jsx(`span`, {
          style: {
            fontSize: 14,
            fontWeight: 600
          },
          children: t
        }), jsxRuntime.jsx(`button`, {
          style: v ? {
            ...OverlayRgb_eX.close_btn,
            ...OverlayRgb_tX.close_btn
          } : OverlayRgb_eX.close_btn,
          onClick: r,
          children: `✕`
        })]
      }), jsxRuntime.jsxs(`div`, {
        style: OverlayRgb_eX.path_bar,
        children: [o && jsxRuntime.jsx(`button`, {
          style: OverlayRgb_eX.up_btn,
          onClick: () => y(o),
          title: `Go up`,
          children: `..`
        }), jsxRuntime.jsx(`span`, {
          style: OverlayRgb_eX.current_path,
          title: i,
          children: i
        })]
      }), m && jsxRuntime.jsx(`div`, {
        style: OverlayRgb_eX.error,
        children: m
      }), jsxRuntime.jsxs(`div`, {
        style: v ? {
          ...OverlayRgb_eX.list,
          ...OverlayRgb_tX.list
        } : OverlayRgb_eX.list,
        children: [d && jsxRuntime.jsx(`div`, {
          style: OverlayRgb_eX.empty,
          children: `Loading...`
        }), !d && c.length === 0 && !m && jsxRuntime.jsx(`div`, {
          style: OverlayRgb_eX.empty,
          children: `No subdirectories`
        }), !d && c.map((e, t) => jsxRuntime.jsxs(`div`, {
          style: {
            ...OverlayRgb_eX.item,
            ...(t === g ? OverlayRgb_eX.item_selected : {})
          },
          onClick: () => y(e.path),
          onMouseEnter: () => _(t),
          children: [jsxRuntime.jsx(`span`, {
            style: OverlayRgb_eX.folder_icon,
            children: `📁`
          }), jsxRuntime.jsx(`span`, {
            style: OverlayRgb_eX.dir_name,
            children: e.name
          })]
        }, e.path))]
      }), jsxRuntime.jsx(`div`, {
        style: OverlayRgb_eX.footer,
        children: jsxRuntime.jsxs(`button`, {
          style: v ? {
            ...OverlayRgb_eX.select_btn,
            ...OverlayRgb_tX.select_btn
          } : OverlayRgb_eX.select_btn,
          className: `sessionDae-btn`,
          onClick: () => n(i),
          children: [`Select: `, Helper_511_y4(i)]
        })
      })]
    })
  });
}

// ── FunctionDeclaration · ModelDirectory_
export function ModelDirectory_(e) {
  let t = typeof e?.main_model == `string` ? e.main_model : ``,
    n = Array.isArray(e?.catalog) ? e.catalog : [],
    r = Array.isArray(e?.provider_models) ? e.provider_models : [];
  if (r.length === 0) return {
    model_id: ``,
    source: `recommended`,
    notice: ``
  };
  if (t === ``) return {
    model_id: r[0].id,
    source: `recommended`,
    notice: ``
  };
  let i = n.find(e => e.id === t);
  return i ? r.some(e => e.id === t) ? {
    model_id: t,
    source: `main`,
    notice: ``
  } : {
    model_id: t,
    source: `main`,
    provider_id: i.provider,
    notice: ``
  } : {
    model_id: r[0].id,
    source: `recommended`,
    notice: `主模型 ${t} 不在当前网关目录，已改用 ${r[0].id}`
  };
}

// ── FunctionDeclaration · Helper_1279_uX
function Helper_1279_uX(e) {
  return !e.parentSessionId && !e.dispatchMeta && !e.importedFrom && !e.workspaceMissing;
}

// ── FunctionDeclaration · Workspace_
export function Workspace_(e, t, n, r = [], i = Util_1276_oX) {
  let a = Helper_13_x(n),
    o = new Map();
  for (let t of e) {
    if (!Helper_1279_uX(t)) continue;
    let e = Helper_13_x(t.workspace || ``);
    if (!e || a && e === a) continue;
    let n = Helper_1278_lX(t),
      r = o.get(e);
    (!r || n > r.last) && o.set(e, {
      path: e,
      last: n
    });
  }
  for (let e of r) {
    let t = Helper_13_x(e?.path || ``);
    if (!t || a && t === a) continue;
    let n = typeof e.used_at == `number` && Number.isFinite(e.used_at) ? e.used_at : 0,
      r = o.get(t);
    r ? n > r.last && (r.last = n) : o.set(t, {
      path: t,
      last: n
    });
  }
  let s = t ? e.find(e => e.id === t) : void 0,
    c = s && Helper_1279_uX(s) ? Helper_13_x(s.workspace || ``) : ``,
    l = c && c !== a ? c : ``;
  l && !o.has(l) && o.set(l, {
    path: l,
    last: Helper_1278_lX(s)
  });
  let u = Math.max(0, Math.floor(i)),
    d = [...o.values()].sort((e, t) => {
      if (l) {
        if (e.path === l) return -1;
        if (t.path === l) return 1;
      }
      return t.last - e.last;
    }).slice(0, u).map(e => ({
      path: e.path,
      display_path: e.path,
      name: Helper_1277_cX(e.path),
      last_active_at: e.last,
      is_current: l !== `` && e.path === l,
      is_default: !1
    }));
  return d.push({
    path: ``,
    display_path: n || ``,
    name: `默认工作区`,
    last_active_at: s ? Helper_1278_lX(s) : 0,
    is_current: !!c && c === a,
    is_default: !0
  }), d;
}

// ── FunctionDeclaration · FolderFile_
export function FolderFile_(e) {
  let t = (e || ``).trim();
  return t ? t === `.` || t === `..` ? {
    ok: !1,
    error: `文件夹名不能是 . 或 ..`
  } : t.includes(`/`) || t.includes(`\\`) ? {
    ok: !1,
    error: `文件夹名不能包含路径分隔符`
  } : t.length > Util_1276_sX ? {
    ok: !1,
    error: `文件夹名不能超过 ${Util_1276_sX} 个字符`
  } : {
    ok: !0
  } : {
    ok: !1,
    error: `请输入文件夹名`
  };
}
