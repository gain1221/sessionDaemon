// sessionDae/client/src/modules/composer/part-3.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：composer — 输入与提交：输入框、附件条、模型/推理强度/权限选择器、上下文与 Token 用量表、提交控制与中断。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { ModelSettingsView } from "./part-2.ts";
import { Icon, SideGripView, WithNameView } from "../icons/part-1.ts";
import { Component_995, Icon_960Icon, Icons_966_xF, Icons_966_yF, SessionRenameView, SidebarView, WithSizeView } from "../icons/part-2.ts";
import { WorkspacePane } from "../sessions/part-2.ts";
import { Helper_191_as } from "../shared/part-1.ts";
import { Helper_604_ox } from "../shared/part-2.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { Helper_704_sC, Helper_723_Z, Helper_889_hj } from "../shared/part-3.ts";
import { Helper_978_dI, Helper_979_fI, Helper_981_mI, Helper_982_hI, Helper_983_gI, Helper_984_I, Helper_985_vI, Helper_991_wI, Helper_992_TI, Helper_993_EI } from "../shared/part-4.ts";
import { useModalRequestStore } from "../store/part-1.ts";
import { BUBBLE_COLOR_TOKENS, UI_THEME_TOKENS } from "../transcript/part-1.ts";
import { Helper_932_aP, MessageClamp_cA, MessageClamp_oA, MessageClamp_sA, SideChat_ } from "../transcript/part-2.ts";
import { CopyTask_cI, CopyTask_oI, Transcript_994_eL, Transcript_994_tL } from "../transcript/part-3.ts";

// ── FunctionDeclaration · SessionThinkingView
export function SessionThinkingView({
  id: e,
  thread: t,
  tabs: n,
  mobile: r,
  hidden: i,
  children: a,
  on_collapse: o,
  titleFor: s,
  saveTitle: c,
  on_select: l,
  on_dismiss: d,
  on_close: f,
  on_new_tab: m,
  on_retry: h,
  stopped: g,
  firstInputStatus: _,
  on_retry_first: y
}) {
  React.useEffect(() => {
    if (r && !i) return Helper_704_sC(window, e, o);
  }, [r, i, e, o]);
  let [, b] = React.useState(0);
  function x(e) {
    if (!e.child) return;
    let t = window.prompt(`btw 标题（留空恢复自动标题）`, s(e.child) || e.question.slice(0, 28));
    t !== null && (c(e.child, t.trim().slice(0, 64)), b(e => e + 1));
  }
  let [S, C] = React.useState(!1),
    [w, T] = React.useState(null),
    {
      live: E,
      error: D
    } = t,
    O = n.filter(e => e.ticket === E.ticket || e.open),
    k = React.useRef(null);
  return React.useEffect(() => {
    i || k.current?.scrollIntoView({
      block: `nearest`,
      inline: `nearest`
    });
  }, [E.ticket, i]), React.useEffect(() => {
    i && C(!1);
  }, [i, E.ticket]), jsxRuntime.jsxs(`aside`, {
    hidden: i,
    ...SideChat_(r, S),
    "aria-label": `btw`,
    onClick: e => e.stopPropagation(),
    onKeyDown: e => {
      e.stopPropagation(), e.key === `Escape` && !e.nativeEvent.isComposing && !e.defaultPrevented && (S ? C(!1) : o());
    },
    children: [!r && !S && jsxRuntime.jsx(SideGripView, {}), jsxRuntime.jsxs(`header`, {
      className: `side-head`,
      children: [r && jsxRuntime.jsx(`button`, {
        type: `button`,
        className: `side-btn`,
        "aria-label": `返回主会话`,
        title: `返回主会话`,
        onClick: o,
        children: jsxRuntime.jsx(Icon, {
          name: `chevron-left`,
          size: 19
        })
      }), jsxRuntime.jsx(`div`, {
        className: `side-tabs`,
        "aria-label": `btw标签`,
        children: O.map(e => {
          let t = e.ticket === E.ticket,
            n = function (e) {
              let t = O.indexOf(e);
              return e.child && s(e.child) || e.question.replace(/\s+/g, ` `).slice(0, 40) || `侧边聊天` + (t === 0 ? `` : ` ` + (t + 1));
            }(e);
          return jsxRuntime.jsxs(`div`, {
            ref: t ? k : null,
            className: `side-tab` + (t ? ` selected` : ``),
            children: [jsxRuntime.jsxs(`button`, {
              type: `button`,
              className: `side-tab-label`,
              "aria-pressed": t,
              title: n,
              disabled: !E.child && !E.draft,
              onClick: () => l(e.ticket),
              children: [jsxRuntime.jsx(WithSizeView, {}), jsxRuntime.jsx(`span`, {
                children: n
              })]
            }), jsxRuntime.jsx(`button`, {
              type: `button`,
              className: `side-btn tab-dismiss`,
              title: `关闭标签，保留对话`,
              disabled: !E.child && !E.draft,
              "aria-label": `关闭 ` + n,
              onClick: () => d(e.ticket),
              children: jsxRuntime.jsx(Icon, {
                name: `close`,
                size: 14
              })
            })]
          }, e.ticket);
        })
      }), jsxRuntime.jsx(`button`, {
        type: `button`,
        className: `side-btn`,
        title: `新建 btw`,
        "aria-label": `新建btw`,
        disabled: !E.child && !E.draft,
        onClick: m,
        children: jsxRuntime.jsx(Icon, {
          name: `plus`
        })
      }), jsxRuntime.jsx(`div`, {
        className: `side-menu-slot`,
        ref: T
      }), jsxRuntime.jsx(SidebarView, {
        expanded: S,
        onToggle: () => C(e => !e)
      }), !r && jsxRuntime.jsx(`button`, {
        type: `button`,
        className: `side-btn`,
        title: `收起侧栏，保留对话`,
        "aria-label": `收起侧栏`,
        onClick: () => o(),
        children: jsxRuntime.jsx(WithNameView, {
          name: `side`,
          size: 17
        })
      })]
    }), E.child && (_ === `failed` || _ === `unknown`) && jsxRuntime.jsxs(`div`, {
      className: `side-delivery`,
      role: `alert`,
      children: [jsxRuntime.jsx(`span`, {
        children: _ === `failed` ? `首问发送失败` : `首问可能已送达，请先核对会话记录`
      }), jsxRuntime.jsx(`button`, {
        type: `button`,
        className: `side-btn side-retry`,
        onClick: y,
        children: _ === `failed` ? `重试首问` : `确认重发`
      })]
    }), E.draft || !E.child && !D && a ? jsxRuntime.jsx(MessageClamp_cA.Provider, {
      value: w,
      children: a
    }) : E.child ? jsxRuntime.jsx(MessageClamp_sA.Provider, {
      value: {
        rename: () => x(E),
        remove: function () {
          window.confirm(`永久删除当前 btw 及记录？运行中的任务会停止，此操作无法撤销。`) && f(E);
        }
      },
      children: jsxRuntime.jsxs(MessageClamp_cA.Provider, {
        value: w,
        children: [g && jsxRuntime.jsx(SessionRenameView, {
          pending: !1
        }), a]
      })
    }) : jsxRuntime.jsxs(`div`, {
      className: `side-body`,
      children: [E.question && jsxRuntime.jsx(`div`, {
        className: `side-q`,
        children: jsxRuntime.jsx(MessageClamp_oA, {
          item: {
            kind: `user`,
            text: E.question,
            key: `start`,
            truncated: !1
          },
          mobile: r
        })
      }), D ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
        children: [jsxRuntime.jsx(`div`, {
          role: `alert`,
          children: D
        }), jsxRuntime.jsx(`button`, {
          type: `button`,
          className: `side-btn side-retry`,
          onClick: h,
          children: `重试`
        })]
      }) : jsxRuntime.jsx(`span`, {
        className: `side-wait-dots`,
        role: `status`,
        "aria-label": `正在思考`,
        children: `•••`
      })]
    })]
  });
}

// ── FunctionDeclaration · AttachmentToggle
export function AttachmentToggle({
  session: e,
  draft: t,
  edit: n,
  start: r,
  commands: i,
  connected: a,
  pending: o = !1,
  question: s,
  mobile: c
}) {
  let l = React.useRef(null),
    d = React.useRef(null),
    [f, m] = React.useState(null),
    h = React.useRef(e => {
      let t = l.current;
      t && (t.setRangeText(e, t.selectionStart, t.selectionEnd, `end`), n({
        text: t.value
      }));
    }),
    g = () => {
      a && t.text.trim() && r(t);
    };
  function _(e) {
    e?.length && r({
      ...t,
      files: Array.from(e)
    });
  }
  return jsxRuntime.jsxs(`div`, {
    className: `sessionDae-bubble-root side-draft-root`,
    children: [jsxRuntime.jsx(SessionRenameView, {
      pending: !1
    }), jsxRuntime.jsx(`div`, {
      className: `side-body`,
      children: o ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
        children: [s && jsxRuntime.jsx(`div`, {
          className: `side-q`,
          children: jsxRuntime.jsx(MessageClamp_oA, {
            item: {
              kind: `user`,
              key: `start`,
              text: s,
              truncated: !1
            },
            mobile: c
          })
        }), jsxRuntime.jsx(`span`, {
          role: `status`,
          "aria-label": `正在思考`,
          className: `side-wait-dots`,
          children: `•••`
        })]
      }) : jsxRuntime.jsxs(`div`, {
        className: `side-welcome`,
        children: [jsxRuntime.jsx(WithSizeView, {
          size: 30
        }), jsxRuntime.jsx(`strong`, {
          children: `侧边聊天`
        }), jsxRuntime.jsx(`span`, {
          children: `这里继续提问，不会打断主聊天`
        })]
      })
    }), jsxRuntime.jsxs(`div`, {
      className: `sessionDae-side-composer`,
      inert: o || void 0,
      onDragOver: e => {
        e.dataTransfer.types.includes(`Files`) && e.preventDefault();
      },
      onDrop: e => {
        e.dataTransfer.files.length && (e.preventDefault(), e.stopPropagation(), _(e.dataTransfer.files));
      },
      children: [jsxRuntime.jsx(`input`, {
        hidden: !0,
        type: `file`,
        multiple: !0,
        ref: d,
        onChange: e => {
          _(e.target.files), e.target.value = ``;
        }
      }), jsxRuntime.jsx(WorkspacePane, {
        commands: i,
        mode: f,
        change: m,
        editor: l,
        inject: h,
        attachment: jsxRuntime.jsxs(`button`, {
          type: `button`,
          className: `quick-add sessionDae-attachment-toggle`,
          "aria-label": `会话附件`,
          title: `选择文件并启动 btw 上传`,
          onClick: () => d.current?.click(),
          children: [jsxRuntime.jsx(WithNameView, {
            name: `paperclip`,
            size: 14
          }), `附件`]
        })
      }), jsxRuntime.jsx(`div`, {
        className: `sessionDae-input-outer`,
        style: {
          position: `relative`
        },
        children: jsxRuntime.jsxs(`div`, {
          className: `side-input`,
          children: [jsxRuntime.jsx(`textarea`, {
            autoFocus: !0,
            ref: l,
            "aria-label": `btw输入`,
            placeholder: o ? `接着问…` : `问个新问题…`,
            value: o ? `` : t.text,
            onChange: e => {
              n({
                text: e.target.value
              }), e.target.value === `/` && !e.nativeEvent.isComposing && m(`insert`);
            },
            onPaste: e => {
              e.clipboardData.files.length && (e.preventDefault(), _(e.clipboardData.files));
            },
            onKeyDown: e => {
              e.key === `Enter` && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229 && (e.preventDefault(), g());
            }
          }), jsxRuntime.jsx(`div`, {
            className: `side-actions`,
            children: jsxRuntime.jsx(`button`, {
              type: `button`,
              "aria-label": `发送`,
              onClick: g,
              disabled: o || !a || !t.text.trim(),
              children: jsxRuntime.jsx(`svg`, {
                width: `20`,
                height: `20`,
                viewBox: `0 0 24 24`,
                fill: `none`,
                stroke: `currentColor`,
                strokeWidth: `1.7`,
                strokeLinecap: `round`,
                strokeLinejoin: `round`,
                children: jsxRuntime.jsx(`path`, {
                  d: `M12 20V4m-7 7 7-7 7 7`
                })
              })
            })
          })]
        })
      }), jsxRuntime.jsx(ModelSettingsView, {
        session: e,
        parent: e.id,
        busy: !1,
        connected: a,
        draft: t,
        edit: n
      })]
    })]
  });
}

// ── FunctionDeclaration · Helper_890_gj
export function Helper_890_gj(e, t, n, r, i) {
  let a = new Map();
  if (t != null) {
    for (let e of t.active_agents) a.set(e.agent_id, e);
    for (let e of t.ended_agents ?? []) a.has(e.agent_id) || a.set(e.agent_id, e);
  }
  return e.map(e => {
    let t = i?.get(e.agent_id) ?? a.get(e.agent_id),
      o = e;
    if (t != null) {
      let n = typeof t.description == `string` ? t.description : ``,
        r = typeof t.agent_type == `string` ? t.agent_type : ``,
        i = e.description === `` && n !== ``,
        a = e.agent_type === `` && r !== ``;
      (i || a) && (o = {
        ...e,
        ...(i ? {
          description: n
        } : {}),
        ...(a ? {
          agent_type: r
        } : {})
      });
    }
    if (t != null && t.terminal_status != null) {
      let r = Helper_889_hj(n, e.agent_id);
      if (t.terminal_time != null && r != null && r > t.terminal_time) return o;
      let i = t.terminal_usage ?? o.usage,
        a = t.terminal_context,
        s = i != null && a != null ? {
          ...i,
          context_tokens: a.tokens,
          context_limit: a.limit
        } : i;
      return {
        ...o,
        status: Helper_191_as(t.terminal_status),
        ...(s == null ? {} : {
          usage: s
        })
      };
    }
    if (t != null && t.terminal_status == null && t.liveness != null) {
      if (t.liveness === `running`) {
        if (r) return o;
      } else return e.status === `running` ? {
        ...o,
        status: `interrupted`
      } : o;
    }
    return e.status === `running` && !r ? {
      ...o,
      status: `interrupted`
    } : o;
  });
}

// ── FunctionDeclaration · Helper_899_Tj
export function Helper_899_Tj(e, t, n, r, i, a = null) {
  if (e == null) return;
  let o = null,
    s = !0;
  for (let e of t) e.agent_id == null && (s = !1, o === null || e.time > o) && (o = e.time);
  let c = function (e, t) {
      return e === null ? t : t === null ? e : Math.max(e, t);
    }(e.main_last_activity, o),
    l = new Map();
  for (let e of n) l.set(e.agent_id, {
    agent_id: e.agent_id,
    description: e.description,
    agent_type: e.agent_type,
    status: e.status,
    last_time: e.last_time
  });
  for (let t of e.active_agents) {
    let e = l.get(t.agent_id);
    e === void 0 ? l.set(t.agent_id, {
      agent_id: t.agent_id,
      description: ``,
      agent_type: ``,
      status: t.terminal_status == null ? t.liveness === `running` ? `running` : t.liveness === `interrupted` ? `interrupted` : `unknown` : Helper_191_as(t.terminal_status),
      last_time: t.last_time
    }) : e.last_time = Math.max(e.last_time, t.last_time);
  }
  let u = Array.from(l.values()).filter(e => r - e.last_time <= 18e5 && e.last_time <= r + 3e5);
  u.sort((e, t) => t.last_time - e.last_time);
  let d = u.reduce((e, t) => t.status === `running` || t.status === `unknown` ? e + 1 : e, 0),
    f = c !== null && r - c >= 3e5,
    p = f && i && a === null;
  return {
    main_last_time: c,
    main_empty: s,
    agents_window: u,
    agents_window_total: u.length,
    agents_window_running: d,
    agents_total: e.agents_total,
    silence_claim: p,
    ribbon_visible: !s && f && d > 0 && i && a === null,
    attention: (s || f) && d > 0 && i
  };
}

// ── FunctionDeclaration · ThinkingSearch_
function ThinkingSearch_(e) {
  let t = [];
  return e.thinking_tokens > 0 && t.push(`思考 ${Helper_979_fI(e.thinking_tokens)}`), e.bash_count > 0 && t.push(`❯ ${e.bash_count} bash`), e.read_count > 0 && t.push(`▤ ${e.read_count} read`), e.search_count > 0 && t.push(`⌕ ${e.search_count} 搜索`), e.edit_count > 0 && t.push(`✎ ${e.edit_count} 编辑`), e.other_count > 0 && t.push(`◈ ${e.other_count} 其他`), e.task_count > 0 && t.push(`◷ ${e.task_count} 任务`), t.join(` · `);
}

// ── FunctionDeclaration · Helper_986_yI
function Helper_986_yI(e) {
  if (e.kind === `thinking`) {
    let t = e.text.trim();
    return t === `` ? void 0 : t.length > 60 ? t.slice(0, 59) + `…` : t;
  }
  if (e.kind === `tool`) {
    let t = Helper_932_aP(e.item.toolArgs);
    return t === `` ? void 0 : t;
  }
  if (e.kind === `task`) {
    let t = e.item.label.trim();
    return t === `` ? void 0 : t.length > 60 ? t.slice(0, 59) + `…` : t;
  }
  return e.item.countText;
}

// ── FunctionDeclaration · Helper_987_bI
function Helper_987_bI(e) {
  let t = {
    thinking_tokens: 0,
    bash_count: 0,
    read_count: 0,
    search_count: 0,
    edit_count: 0,
    other_count: 0,
    task_count: 0
  };
  for (let n of e) {
    if (n.kind === `thinking`) {
      n.text !== `` && (t.thinking_tokens += Helper_978_dI(n.text.length));
      continue;
    }
    if (n.kind === `task`) {
      t.task_count++;
      continue;
    }
    if (n.kind === `tool_group`) {
      t.search_count += n.item.searchCount, t.read_count += n.item.readCount + n.item.listCount;
      continue;
    }
    let e = n.item.toolName;
    Helper_982_hI(e) ? t.bash_count++ : Helper_983_gI(e) ? t.read_count++ : Helper_984_I(e) ? t.search_count++ : Helper_985_vI(e) ? t.edit_count++ : t.other_count++;
  }
  let n = e[e.length - 1],
    r = n === void 0 ? void 0 : Helper_986_yI(n);
  return {
    ...t,
    text: ThinkingSearch_(t),
    ...(r === void 0 ? {} : {
      hint: r
    })
  };
}

// ── FunctionDeclaration · Helper_988_xI
export function Helper_988_xI(e, t) {
  let n = [],
    r = null,
    i = null,
    a = () => {
      r !== null && (r.summary = Helper_987_bI(r.members), n.push(r), r = null);
    },
    o = () => {
      i !== null && (n.push({
        kind: `tile_run`,
        key: `tilerun:${i[0].key}`,
        items: i
      }), i = null);
    },
    s = e => {
      (r === null || r.members.length >= 60) && (a(), o(), r = {
        kind: `fold`,
        key: `fold:${e.kind === `thinking` ? e.key : e.item.key}`,
        members: [],
        summary: Helper_987_bI([]),
        live: !1,
        trailing: !1,
        auto_open: !1
      }), r.members.push(e), (e.kind === `thinking` ? e.isStreaming === !0 : e.kind === `tool` ? e.item.state === `running` : e.kind !== `task` && e.item.isActive === !0) && (r.live = !0);
    };
  for (let t of e) switch (t.kind) {
    case `assistant`:
      o(), t.thinking !== `` && s({
        kind: `thinking`,
        key: `think:${t.key}`,
        text: t.thinking,
        isStreaming: t.isStreaming === !0,
        ...(t.thinkingStartMs === void 0 ? {} : {
          thinkingStartMs: t.thinkingStartMs
        }),
        ...(t.time === void 0 ? {} : {
          time: t.time
        })
      }), t.text === `` ? t.thinking === `` && t.truncated && (a(), n.push(t)) : (a(), n.push(t));
      break;
    case `tool`:
      t.state === `error` ? (a(), o(), n.push(t)) : s({
        kind: `tool`,
        item: t
      });
      break;
    case `tool_group`:
      s({
        kind: `tool_group`,
        item: t
      });
      break;
    case `task`:
      t.shell_task === !0 ? s({
        kind: `task`,
        item: t
      }) : (a(), i === null && (i = []), i.push(t));
      break;
    default:
      a(), o(), n.push(t);
  }
  a(), o();
  let c = -1;
  for (let e = n.length - 1; e >= 0; e--) if (n[e].kind !== `queued`) {
    c = e;
    break;
  }
  let l = t?.session_streaming === !0;
  for (let e = 0; e < n.length; e++) {
    let t = n[e];
    t.kind === `fold` && (t.trailing = e === c, t.auto_open = l && (t.trailing || e + 1 === c && Helper_981_mI(n[e + 1])));
  }
  return n;
}

// ── VariableDeclaration · Composer_996_rL, Composer_996_iL, Composer_996_aL
export var Composer_996_rL = {
    streaming_box: {
      borderLeft: `1px solid ${BUBBLE_COLOR_TOKENS.thinkingAccent}`,
      maxWidth: `100%`,
      paddingLeft: UI_THEME_TOKENS.spacing,
      margin: `${UI_THEME_TOKENS.spacing / 2}px 0`
    },
    header: {
      display: `flex`,
      alignItems: `center`,
      columnGap: `${UI_THEME_TOKENS.spacing / 2}px`
    },
    dot: {
      width: 7,
      height: 7,
      borderRadius: `50%`,
      background: BUBBLE_COLOR_TOKENS.thinkingAccent,
      display: `inline-block`
    },
    label: {
      color: BUBBLE_COLOR_TOKENS.thinkingDim,
      fontSize: 12
    },
    chars: {
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: 12,
      color: BUBBLE_COLOR_TOKENS.thinkingDim
    },
    tail: {
      height: `${3 * UI_THEME_TOKENS.lineHeight}em`,
      overflow: `hidden`,
      overflowAnchor: `none`,
      maskImage: `linear-gradient(180deg, transparent 0, black 14%, black 100%)`,
      WebkitMaskImage: `linear-gradient(180deg, transparent 0, black 14%, black 100%)`,
      color: BUBBLE_COLOR_TOKENS.thinkingDim,
      fontSize: UI_THEME_TOKENS.fontSize,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`
    },
    settled_box: {
      maxWidth: `100%`,
      margin: `${UI_THEME_TOKENS.spacing / 2}px 0`
    },
    summary_header: {
      display: `inline-flex`,
      alignItems: `center`,
      gap: 6,
      height: 27,
      padding: `0 8px 0 6px`,
      borderRadius: 7,
      border: `1px solid transparent`,
      cursor: `pointer`,
      color: BUBBLE_COLOR_TOKENS.thinkingDim,
      whiteSpace: `nowrap`,
      fontSize: 12,
      lineHeight: 1,
      width: `fit-content`,
      transition: `background 0.15s ease`
    },
    summary_duration: {
      color: BUBBLE_COLOR_TOKENS.thinkingDim,
      flexShrink: 0,
      fontSize: 12
    },
    summary_chars: {
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      fontSize: 12,
      color: BUBBLE_COLOR_TOKENS.thinkingDim
    },
    expanded_box: {
      maxHeight: `40vh`,
      maxWidth: 820,
      overflowY: `auto`,
      color: BUBBLE_COLOR_TOKENS.timestamp,
      fontSize: UI_THEME_TOKENS.fontSize,
      lineHeight: UI_THEME_TOKENS.lineHeight,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`,
      margin: `${UI_THEME_TOKENS.spacing / 2}px 0 0`
    },
    md_heading: {
      fontWeight: `bold`
    },
    md_code: {
      fontFamily: UI_THEME_TOKENS.fontFamilyMono,
      background: Helper_723_Z(BUBBLE_COLOR_TOKENS.panelFill, .38),
      border: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .07)}`,
      borderRadius: `${Math.floor(UI_THEME_TOKENS.radius * .625)}px`,
      padding: `${UI_THEME_TOKENS.spacing / 2}px ${UI_THEME_TOKENS.spacing}px`,
      margin: `${UI_THEME_TOKENS.spacing / 2}px 0`,
      whiteSpace: `pre-wrap`,
      wordBreak: `break-word`
    }
  },
  Composer_996_iL = React.memo(function ({
    text: e,
    isStreaming: t,
    thinkingStartMs: n,
    mobile: r
  }) {
    let [i, a] = React.useState(!1),
      [o, s] = React.useState(null),
      c = React.useRef(!1),
      l = t ? Helper_991_wI(e, 720) : e,
      d = React.useRef(null);
    React.useEffect(() => {
      t ? (c.current = !0, s(null), a(!1)) : (c.current && n !== void 0 && o === null && s(Date.now() - n), c.current = !1);
    }, [t, n, o]), React.useLayoutEffect(() => {
      let e = d.current;
      e && t && (e.scrollTop = e.scrollHeight);
    }, [l, t]);
    let f = Helper_992_TI(function (e) {
        return Math.max(1, Math.round(e / 4));
      }(e.length)),
      m = o === null ? null : Helper_993_EI(o);
    return t ? jsxRuntime.jsxs(`div`, {
      style: r ? {
        ...Composer_996_rL.streaming_box,
        maxWidth: `100%`,
        minWidth: 0,
        boxSizing: `border-box`,
        overflowWrap: `anywhere`
      } : Composer_996_rL.streaming_box,
      children: [jsxRuntime.jsx(`style`, {
        children: Transcript_994_eL
      }), jsxRuntime.jsxs(`div`, {
        style: Composer_996_rL.header,
        children: [jsxRuntime.jsx(`span`, {
          className: `ThinkingTickerDot_`,
          style: Composer_996_rL.dot
        }), jsxRuntime.jsx(`span`, {
          style: Composer_996_rL.label,
          children: `Thinking`
        }), jsxRuntime.jsx(`span`, {
          style: Composer_996_rL.chars,
          children: f
        })]
      }), jsxRuntime.jsx(`div`, {
        ref: d,
        style: Composer_996_rL.tail,
        children: l
      })]
    }) : jsxRuntime.jsxs(`div`, {
      style: r ? {
        ...Composer_996_rL.settled_box,
        maxWidth: `100%`,
        minWidth: 0,
        boxSizing: `border-box`,
        overflowWrap: `anywhere`
      } : Composer_996_rL.settled_box,
      children: [jsxRuntime.jsx(`style`, {
        children: Transcript_994_tL
      }), jsxRuntime.jsxs(`div`, {
        className: `ThinkingTickerPill_`,
        style: Composer_996_rL.summary_header,
        onClick: () => a(!i),
        role: `button`,
        tabIndex: 0,
        "aria-expanded": i,
        onKeyDown: e => {
          (e.key === `Enter` || e.key === ` `) && (e.preventDefault(), a(!i));
        },
        children: [jsxRuntime.jsx(Icon, {
          name: `sparkle`,
          size: 12,
          style: {
            color: BUBBLE_COLOR_TOKENS.thinkingAccent,
            flexShrink: 0
          }
        }), jsxRuntime.jsx(`span`, {
          style: Composer_996_rL.summary_duration,
          children: m === null ? `Thought · ` : `Thought for ${m} · `
        }), jsxRuntime.jsx(`span`, {
          style: Composer_996_rL.summary_chars,
          children: f
        }), jsxRuntime.jsx(Icon, {
          name: i ? `chevron-down` : `chevron-right`,
          size: 11,
          style: {
            color: BUBBLE_COLOR_TOKENS.timestamp,
            flexShrink: 0
          }
        })]
      }), i ? jsxRuntime.jsx(`div`, {
        style: Composer_996_rL.expanded_box,
        children: Component_995(Helper_604_ox(e))
      }) : null]
    });
  }, function (e, t) {
    return e.text === t.text && e.isStreaming === t.isStreaming && e.thinkingStartMs === t.thinkingStartMs && e.mobile === t.mobile;
  }),
  Composer_996_aL = `
  .FoldRowSummary_:hover { background: ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .05)}; }
  `;

// ── FunctionDeclaration · Helper_997_oL
function Helper_997_oL(e) {
  let t = [],
    n = e.members[0],
    r = n === void 0 ? void 0 : n.kind === `thinking` ? n.time : n.item.time;
  return r !== void 0 && t.push(new Date(r).toLocaleString()), e.summary.hint !== void 0 && t.push(e.summary.hint), t.length === 0 ? void 0 : t.join(` · `);
}

// ── FunctionDeclaration · WithSegmentView
export function WithSegmentView({
  segment: e,
  mobile: t
}) {
  let n = Icon_960Icon(),
    [r, i] = React.useState(null),
    a = n?.Get(e.key),
    o = a === void 0 ? r : a,
    s = t => {
      i(t), n?.Set(e.key, t);
    },
    c = function (e, t) {
      return e === null ? t : e;
    }(o, e.auto_open);
  return jsxRuntime.jsxs(`div`, {
    style: Composer_999_cL.row,
    children: [jsxRuntime.jsx(`style`, {
      children: Composer_996_aL
    }), jsxRuntime.jsxs(`div`, {
      className: `FoldRowSummary_`,
      style: Composer_999_cL.summary,
      role: `button`,
      tabIndex: 0,
      "aria-expanded": c,
      title: Helper_997_oL(e),
      onClick: () => s(!c),
      onKeyDown: e => {
        (e.key === `Enter` || e.key === ` `) && (e.preventDefault(), s(!c));
      },
      children: [jsxRuntime.jsx(`span`, {
        style: Composer_999_cL.caret,
        children: jsxRuntime.jsx(Icon, {
          name: c ? `chevron-down` : `chevron-right`,
          size: 11
        })
      }), jsxRuntime.jsx(`span`, {
        style: Composer_999_cL.glyph,
        children: jsxRuntime.jsx(Icon, {
          name: `sparkle`,
          size: 12
        })
      }), jsxRuntime.jsx(`span`, {
        style: Composer_999_cL.text,
        children: e.summary.text
      }), e.auto_open ? jsxRuntime.jsx(`span`, {
        style: Composer_999_cL.live,
        children: `正在工作`
      }) : null]
    }), c ? jsxRuntime.jsx(`div`, {
      style: Composer_999_cL.body,
      children: e.members.map(e => e.kind === `thinking` ? jsxRuntime.jsx(Composer_996_iL, {
        text: e.text,
        isStreaming: e.isStreaming,
        thinkingStartMs: e.thinkingStartMs,
        mobile: t
      }, e.key) : e.kind === `tool_group` ? jsxRuntime.jsx(Icons_966_xF, {
        item: e.item
      }, e.item.key) : e.kind === `task` ? jsxRuntime.jsx(CopyTask_cI, {
        item: e.item
      }, e.item.key) : e.item.defaultExpanded ? jsxRuntime.jsx(Icons_966_yF, {
        item: e.item
      }, e.item.key) : jsxRuntime.jsx(CopyTask_oI, {
        item: e.item
      }, e.item.key))
    }) : null]
  });
}

// ── VariableDeclaration · Composer_999_cL
var Composer_999_cL = {
  row: {
    maxWidth: `100%`,
    minWidth: 0,
    margin: `${UI_THEME_TOKENS.spacing / 2}px 0`
  },
  summary: {
    display: `inline-flex`,
    alignItems: `center`,
    flexWrap: `wrap`,
    columnGap: 7,
    rowGap: 2,
    minHeight: 27,
    maxWidth: `100%`,
    minWidth: 0,
    boxSizing: `border-box`,
    width: `fit-content`,
    padding: `3px 9px 3px 7px`,
    borderRadius: 7,
    border: `1px solid transparent`,
    background: `transparent`,
    color: BUBBLE_COLOR_TOKENS.thinkingDim,
    fontSize: 12,
    lineHeight: 1.4,
    cursor: `pointer`,
    userSelect: `none`,
    overflowWrap: `anywhere`,
    transition: `background 0.15s ease`
  },
  caret: {
    display: `inline-flex`,
    color: BUBBLE_COLOR_TOKENS.timestamp,
    flexShrink: 0
  },
  glyph: {
    display: `inline-flex`,
    color: BUBBLE_COLOR_TOKENS.thinkingAccent,
    flexShrink: 0
  },
  text: {
    color: BUBBLE_COLOR_TOKENS.thinkingDim,
    fontSize: 12,
    minWidth: 0,
    overflowWrap: `anywhere`
  },
  live: {
    color: BUBBLE_COLOR_TOKENS.runningAccent,
    fontSize: 11,
    flexShrink: 0
  },
  body: {
    minWidth: 0,
    margin: `4px 0 6px ${UI_THEME_TOKENS.spacing / 2}px`,
    padding: `4px 0 4px ${UI_THEME_TOKENS.spacing * 1.5}px`,
    borderLeft: `1px solid ${Helper_723_Z(BUBBLE_COLOR_TOKENS.white, .1)}`
  }
};

// ── FunctionDeclaration · SessionProjectView
export function SessionProjectView({
  session: e
}) {
  let t = useModalRequestStore(e => e.Request),
    n = e.handoff ?? null,
    r = !!n?.draft,
    i = n?.draft ? `` : `此会话没有可用的交接草稿`,
    a = e.workspaceMissing === !0 ? ` · 原项目目录不存在，继续时会新建该目录` : ``;
  return jsxRuntime.jsxs(`div`, {
    style: Interrupt_xR.banner,
    role: `note`,
    children: [jsxRuntime.jsx(`span`, {
      style: Interrupt_xR.icon,
      children: jsxRuntime.jsx(Icon, {
        name: `file`,
        size: 16
      })
    }), jsxRuntime.jsxs(`div`, {
      style: Interrupt_xR.text,
      children: [jsxRuntime.jsx(`strong`, {
        style: Interrupt_xR.title,
        children: `来自 Codex · 只读`
      }), jsxRuntime.jsxs(`span`, {
        style: Interrupt_xR.desc,
        children: [`原始记录保留在 ~/.codex/sessions，不会被修改。`, a]
      })]
    }), jsxRuntime.jsx(`button`, {
      style: {
        ...Interrupt_xR.continue_btn,
        ...(r ? {} : Interrupt_xR.continue_disabled)
      },
      className: `sessionDae-btn sessionDae-btn--secondary`,
      onClick: () => t(e),
      disabled: !r,
      title: i || `用交接草稿新建一个 sessionDae 会话`,
      children: `在 sessionDae 中继续`
    })]
  });
}

// ── VariableDeclaration · Interrupt_xR, Interrupt_SR
export var Interrupt_xR = {
    banner: {
      display: `flex`,
      alignItems: `center`,
      gap: 10,
      padding: `9px 14px`,
      background: DESIGN_TOKENS.tint,
      borderBottom: `1px solid ${DESIGN_TOKENS.tint_border}`,
      color: DESIGN_TOKENS.ink,
      flex: `none`
    },
    icon: {
      color: DESIGN_TOKENS.primary,
      display: `inline-flex`
    },
    text: {
      flex: 1,
      minWidth: 0,
      fontSize: 12.5
    },
    title: {
      fontWeight: 650,
      marginRight: 6
    },
    desc: {
      color: DESIGN_TOKENS.ink_muted_48
    },
    continue_btn: {
      height: 28,
      fontSize: 12,
      flex: `none`
    },
    continue_disabled: {
      opacity: .5,
      cursor: `default`
    }
  },
  Interrupt_SR = {
    running: `运行中`,
    completed: `完成`,
    failed: `失败`,
    killed: `终止`,
    unknown: `未知`,
    interrupted: `中断`
  };

// ── VariableDeclaration · StopInterrupt_dB, StopInterrupt_fB
export var StopInterrupt_dB = `正在中断…`,
  StopInterrupt_fB = `连接已断开,重连后将自动停止`;
