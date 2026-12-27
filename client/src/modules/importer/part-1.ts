// sessionDae/client/src/modules/importer/part-1.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：importer — 历史会话导入：扫描本机、文件导入、格式转换与恢复。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { Helper_644_n7 } from "../composer/part-1.ts";
import { Icon, Icon_532Icon, WithCheckedView, WithNameView } from "../icons/part-1.ts";
import { ApiFetch } from "../nodes/part-1.ts";
import { SessionFile_, useUiPrefsUpdateStore } from "../settings/part-1.ts";
import { Helper_640_T5, Helper_641_E5, Util_646_i7 } from "../shared/part-2.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { DirectoryImportView, Helper_639_w5 } from "../workspace/part-1.ts";

// ── FunctionDeclaration · WelcomeDialog
export function WelcomeDialog({
  choice: e,
  history: t,
  close: n,
  scan: r,
  browse: i,
  restore: a,
  continueWith: o
}) {
  let s = React.useRef(null),
    c = React.useRef(0),
    [l, d] = React.useState(``),
    [f, m] = React.useState(``),
    [h, _] = React.useState(),
    [y, b] = React.useState(!1),
    x = e === `history` ? `恢复历史会话` : `导入 ` + (e === `codex` ? `Codex` : `Claude Code`);
  React.useEffect(() => {
    let e = s.current;
    return e.showModal(), () => {
      c.current++, e.close();
    };
  }, []);
  async function S(t) {
    let n = t.files?.[0];
    if (!n || e === `history`) return;
    let r = ++c.current;
    _(void 0), d(`正在读取…`);
    try {
      let t = await n.text();
      if (r !== c.current) return;
      _(SessionFile_(e, t)), m(n.name), d(``);
    } catch (e) {
      if (r !== c.current) return;
      d(e instanceof Error ? e.message : `读取失败，请重新选择会话文件。`), t.value = ``;
    }
  }
  return jsxRuntime.jsxs(`dialog`, {
    className: `sessionDae-welcome-dialog`,
    ref: s,
    "aria-label": x,
    onClose: e => {
      e.currentTarget.open || n();
    },
    onKeyDown: e => e.stopPropagation(),
    children: [jsxRuntime.jsxs(`header`, {
      children: [jsxRuntime.jsx(`b`, {
        children: y && h ? h.name : x
      }), jsxRuntime.jsx(`button`, {
        "aria-label": `关闭`,
        onClick: n,
        children: jsxRuntime.jsx(WithNameView, {
          name: `x`
        })
      })]
    }), e === `history` ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
      children: [t.length === 0 && jsxRuntime.jsx(`p`, {
        children: `暂无已停止的会话。`
      }), t.map(e => jsxRuntime.jsxs(`button`, {
        className: `restore-entry`,
        onClick: () => {
          n(), a(e);
        },
        children: [jsxRuntime.jsxs(`span`, {
          children: [jsxRuntime.jsx(`b`, {
            className: `clip`,
            children: e.name
          }), jsxRuntime.jsx(`small`, {
            className: `clip`,
            children: e.workspace
          })]
        }), jsxRuntime.jsxs(`span`, {
          children: [e.readOnly ? `查看` : `恢复`, ` →`]
        })]
      }, e.id)), jsxRuntime.jsx(`footer`, {
        children: jsxRuntime.jsx(`button`, {
          onClick: () => {
            n(), i();
          },
          children: `从目录恢复历史会话`
        })
      })]
    }) : y && h ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
      children: [jsxRuntime.jsxs(`p`, {
        children: [h.project, ` · 仅在本页预览，继续时可编辑草稿。`]
      }), jsxRuntime.jsx(`div`, {
        className: `sessionDae-import-read`,
        children: h.messages.map((e, t) => jsxRuntime.jsxs(`article`, {
          children: [jsxRuntime.jsx(`b`, {
            children: e.role === `user` ? `你` : `助手`
          }), jsxRuntime.jsx(`div`, {
            className: `imported-text`,
            children: e.text
          })]
        }, t))
      }), jsxRuntime.jsxs(`footer`, {
        children: [jsxRuntime.jsx(`button`, {
          onClick: () => b(!1),
          children: `返回`
        }), jsxRuntime.jsx(`button`, {
          className: `confirm`,
          onClick: () => {
            let e = h.messages.map(e => (e.role === `user` ? `用户` : `助手`) + `：
` + e.text).join(`

`);
            n(), o(h.name, `以下是导入的历史对话，供参考。

` + e + `

`);
          },
          children: `带入新会话草稿`
        })]
      })]
    }) : jsxRuntime.jsxs(jsxRuntime.Fragment, {
      children: [jsxRuntime.jsxs(`p`, {
        children: [`选择一个 `, e === `codex` ? `Codex` : `Claude Code`, ` 会话文件。仅在本页读取用户与助手的文字消息。`]
      }), jsxRuntime.jsxs(`label`, {
        className: `import-pick`,
        children: [jsxRuntime.jsx(WithNameView, {
          name: `file`
        }), jsxRuntime.jsx(`b`, {
          children: `选择会话文件`
        }), jsxRuntime.jsx(`small`, {
          children: `JSONL / JSON`
        }), jsxRuntime.jsx(`input`, {
          type: `file`,
          "aria-label": `选择会话文件`,
          accept: `.jsonl,.json,.ndjson,application/json`,
          onChange: e => S(e.currentTarget)
        })]
      }), jsxRuntime.jsxs(`div`, {
        id: `importFeedback`,
        "aria-live": `polite`,
        children: [l, h && jsxRuntime.jsxs(jsxRuntime.Fragment, {
          children: [jsxRuntime.jsx(`b`, {
            children: f
          }), ` · `, h.messages.length, ` 条消息`, jsxRuntime.jsxs(`label`, {
            children: [`会话名称`, jsxRuntime.jsx(`input`, {
              maxLength: 60,
              value: h.name,
              onChange: e => _({
                ...h,
                name: e.target.value
              })
            })]
          }), jsxRuntime.jsxs(`label`, {
            children: [`项目名称`, jsxRuntime.jsx(`input`, {
              maxLength: 60,
              value: h.project,
              onChange: e => _({
                ...h,
                project: e.target.value
              })
            })]
          })]
        })]
      }), jsxRuntime.jsxs(`footer`, {
        children: [jsxRuntime.jsx(`button`, {
          onClick: () => {
            n(), r(e);
          },
          children: `扫描本机会话`
        }), jsxRuntime.jsx(`button`, {
          onClick: n,
          children: `取消`
        }), jsxRuntime.jsx(`button`, {
          className: `confirm`,
          id: `confirmImport`,
          disabled: !h?.name.trim() || !h?.project.trim(),
          onClick: () => b(!0),
          children: `导入会话`
        })]
      })]
    })]
  });
}

// ── FunctionDeclaration · Input
export function Input({
  on_close: e,
  initial_source: t = `claude-code`,
  on_file: n,
  on_imported: r
}) {
  let [i, a] = React.useState(t),
    [o, s] = React.useState({
      "claude-code": Util_646_i7,
      codex: Util_646_i7
    }),
    [c, l] = React.useState({
      "claude-code": new Set(),
      codex: new Set()
    }),
    [d, f] = React.useState({}),
    [m, h] = React.useState(!1),
    [g, _] = React.useState({
      done: 0,
      total: 0
    }),
    [v, y] = React.useState(``),
    b = React.useRef(!0),
    x = React.useRef(null),
    S = Icon_532Icon();
  React.useEffect(() => (b.current = !0, x.current?.focus(), () => {
    b.current = !1;
  }), []);
  let C = React.useCallback(async e => {
      s(t => ({
        ...t,
        [e]: {
          ...t[e],
          status: `loading`,
          error: ``
        }
      }));
      try {
        let t = await ApiFetch(`/api/import/sessions?source=${encodeURIComponent(e)}`, {
            signal: AbortSignal.timeout(3e4)
          }),
          n = await t.json();
        if (!b.current) return;
        if (!t.ok || !Array.isArray(n?.sessions)) {
          s(t => ({
            ...t,
            [e]: {
              ...t[e],
              status: `error`,
              error: n?.error || `扫描失败`
            }
          }));
          return;
        }
        s(t => ({
          ...t,
          [e]: {
            status: `ready`,
            sessions: n.sessions,
            truncated: n.truncated === !0,
            error: ``
          }
        }));
      } catch {
        if (!b.current) return;
        s(t => ({
          ...t,
          [e]: {
            ...t[e],
            status: `error`,
            error: `无法连接服务端`
          }
        }));
      }
    }, []),
    w = React.useRef(!1);
  React.useEffect(() => {
    w.current || (w.current = !0, C(`claude-code`), C(`codex`));
  }, [C]);
  let T = o[i],
    E = c[i],
    D = Helper_640_T5(T.sessions),
    O = D.filter(e => E.has(e.id)).length,
    k = Helper_639_w5(T.sessions, v);
  function A() {
    m || l(e => ({
      ...e,
      [i]: Helper_641_E5(e[i], T.sessions)
    }));
  }
  function j(e) {
    m || e === i || (a(e), y(``));
  }
  async function M() {
    let t = D.filter(e => E.has(e.id)).map(e => e.id);
    if (t.length === 0 || m) return;
    h(!0), _({
      done: 0,
      total: t.length
    });
    let n = {};
    for (let e of t) n[e] = `pending`;
    f(e => ({
      ...e,
      ...n
    }));
    let a = {},
      o = 0,
      c = async () => {
        for (; o < t.length;) {
          let e = t[o++];
          try {
            let t = await ApiFetch(`/api/import/sessions`, {
                method: `POST`,
                headers: {
                  "Content-Type": `application/json`
                },
                body: JSON.stringify({
                  source: i,
                  id: e
                }),
                signal: AbortSignal.timeout(3e4)
              }),
              n = await t.json().catch(() => ({}));
            if (!b.current) return;
            t.ok && n?.ok ? (a[e] = {
              id: e,
              ok: !0,
              draft: typeof n.draft == `string` ? n.draft : ``
            }, f(t => ({
              ...t,
              [e]: `ok`
            })), s(t => ({
              ...t,
              [i]: {
                ...t[i],
                sessions: t[i].sessions.map(t => t.id === e ? {
                  ...t,
                  already_imported: !0
                } : t)
              }
            })), l(t => {
              let n = new Set(t[i]);
              return n.delete(e), {
                ...t,
                [i]: n
              };
            })) : (a[e] = {
              id: e,
              ok: !1,
              draft: ``
            }, f(t => ({
              ...t,
              [e]: `error`
            })));
          } catch {
            if (!b.current) return;
            a[e] = {
              id: e,
              ok: !1,
              draft: ``
            }, f(t => ({
              ...t,
              [e]: `error`
            }));
          }
          _(e => ({
            ...e,
            done: e.done + 1
          }));
        }
      };
    if (await Promise.all([c(), c()]), !b.current) return;
    h(!1);
    let u = Helper_644_n7(t.map(e => a[e] ?? {
      id: e,
      ok: !1,
      draft: ``
    }));
    if (u.all_ok) {
      u.first_id && r && r(u.first_id, u.first_draft), e();
      return;
    }
    let d = useUiPrefsUpdateStore.getState();
    u.ok_count > 0 && d.ShowToast(`success`, `已导入 ${u.ok_count} 个会话`), u.fail_count > 0 && d.ShowToast(`error`, `${u.fail_count} 个会话导入失败，可重试`);
  }
  let N = S ? {
      ...OverlayRgb2.overlay,
      padding: 0,
      alignItems: `stretch`
    } : OverlayRgb2.overlay,
    P = S ? {
      ...OverlayRgb2.dialog,
      width: `100%`,
      maxWidth: `100%`,
      height: `100%`,
      maxHeight: `100%`,
      borderRadius: 0
    } : OverlayRgb2.dialog;
  return jsxRuntime.jsx(`div`, {
    style: N,
    onClick: () => {
      m || e();
    },
    children: jsxRuntime.jsxs(`div`, {
      ref: x,
      style: P,
      className: `import-dialog`,
      role: `dialog`,
      "aria-modal": `true`,
      "aria-label": `导入历史会话`,
      onClick: e => e.stopPropagation(),
      onKeyDown: function (t) {
        if (t.key === `Escape`) t.preventDefault(), t.stopPropagation(), m || e();else {
          if (t.key === `Tab`) {
            let e = x.current;
            if (!e) return;
            let n = [...e.querySelectorAll(`button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])`)].filter(e => e.offsetParent !== null);
            if (n.length === 0) return;
            let r = n[0],
              i = n[n.length - 1],
              a = document.activeElement;
            t.shiftKey && a === r ? (t.preventDefault(), i.focus()) : !t.shiftKey && a === i && (t.preventDefault(), r.focus());
          }
          if ((t.metaKey || t.ctrlKey) && t.key.toLowerCase() === `a`) {
            if (t.target?.tagName === `INPUT`) return;
            t.preventDefault(), A();
          } else if (t.key === `Enter` && !m && O > 0) {
            let e = t.target;
            if (e?.tagName === `INPUT` || e?.tagName === `TEXTAREA`) return;
            t.preventDefault(), M();
          }
        }
      },
      tabIndex: -1,
      children: [m && jsxRuntime.jsx(`div`, {
        style: OverlayRgb2.progress,
        role: `progressbar`,
        "aria-valuemin": 0,
        "aria-valuemax": g.total,
        "aria-valuenow": g.done,
        children: jsxRuntime.jsx(`div`, {
          style: {
            ...OverlayRgb2.progress_bar,
            width: `${g.total ? Math.round(g.done / g.total * 100) : 0}%`
          }
        })
      }), jsxRuntime.jsxs(`div`, {
        style: OverlayRgb2.header,
        children: [jsxRuntime.jsxs(`div`, {
          children: [jsxRuntime.jsx(`div`, {
            style: OverlayRgb2.title,
            children: `导入历史会话`
          }), jsxRuntime.jsxs(`div`, {
            style: OverlayRgb2.subtitle,
            children: [`扫描本机已有的 AI 编程会话；原始文件保持不变。`, n && jsxRuntime.jsx(`button`, {
              type: `button`,
              className: `sessionDae-btn sessionDae-btn--ghost`,
              disabled: m,
              onClick: () => n(i),
              children: `从文件导入`
            })]
          })]
        }), jsxRuntime.jsx(`button`, {
          style: OverlayRgb2.close_btn,
          className: `sessionDae-btn sessionDae-btn--icon sessionDae-btn--ghost`,
          onClick: e,
          disabled: m,
          "aria-label": `关闭`,
          children: jsxRuntime.jsx(Icon, {
            name: `close`,
            size: 16
          })
        })]
      }), jsxRuntime.jsxs(`div`, {
        style: OverlayRgb2.sources,
        role: `tablist`,
        children: [jsxRuntime.jsx(WithSourceView, {
          source: `claude-code`,
          label: `Claude Code`,
          path: `~/.claude/projects`,
          count: Helper_640_T5(o[`claude-code`].sessions).length,
          status: o[`claude-code`].status,
          selected: i === `claude-code`,
          disabled: m,
          on_select: () => j(`claude-code`)
        }), jsxRuntime.jsx(WithSourceView, {
          source: `codex`,
          label: `Codex`,
          path: `~/.codex/sessions`,
          count: Helper_640_T5(o.codex.sessions).length,
          status: o.codex.status,
          selected: i === `codex`,
          disabled: m,
          on_select: () => j(`codex`)
        })]
      }), jsxRuntime.jsx(`div`, {
        style: OverlayRgb2.search_wrap,
        children: jsxRuntime.jsxs(`label`, {
          style: OverlayRgb2.search,
          children: [jsxRuntime.jsx(Icon, {
            name: `search`,
            size: 14
          }), jsxRuntime.jsx(`input`, {
            style: OverlayRgb2.search_input,
            placeholder: `搜索会话名称或路径…`,
            value: v,
            onChange: e => y(e.target.value),
            disabled: m || T.status !== `ready`
          })]
        })
      }), jsxRuntime.jsxs(`div`, {
        style: OverlayRgb2.list,
        onKeyDown: e => e.stopPropagation(),
        children: [T.status === `loading` && jsxRuntime.jsx(`div`, {
          style: OverlayRgb2.empty,
          children: `正在扫描…`
        }), T.status === `error` && jsxRuntime.jsxs(`div`, {
          style: OverlayRgb2.error_block,
          children: [jsxRuntime.jsx(`div`, {
            style: OverlayRgb2.error_text,
            children: T.error
          }), jsxRuntime.jsx(`button`, {
            style: OverlayRgb2.retry,
            className: `sessionDae-btn sessionDae-btn--secondary`,
            onClick: () => C(i),
            children: `重试`
          })]
        }), T.status === `ready` && k.length === 0 && jsxRuntime.jsxs(`div`, {
          style: OverlayRgb2.empty,
          children: [jsxRuntime.jsxs(`div`, {
            children: [`没有找到`, i === `codex` ? ` Codex ` : ` Claude Code `, `会话`]
          }), jsxRuntime.jsx(`div`, {
            style: OverlayRgb2.empty_hint,
            children: i === `codex` ? `~/.codex/sessions` : `~/.claude/projects`
          })]
        }), T.status === `ready` && k.length > 0 && jsxRuntime.jsxs(jsxRuntime.Fragment, {
          children: [jsxRuntime.jsxs(`div`, {
            style: OverlayRgb2.select_all,
            onClick: A,
            role: `checkbox`,
            "aria-checked": O > 0 && O === D.length,
            "aria-disabled": m,
            tabIndex: m ? -1 : 0,
            onKeyDown: e => {
              m || (e.key === ` ` || e.key === `Enter`) && (e.preventDefault(), e.stopPropagation(), A());
            },
            children: [jsxRuntime.jsx(WithCheckedView, {
              checked: O > 0 && O === D.length
            }), jsxRuntime.jsxs(`span`, {
              style: OverlayRgb2.select_all_text,
              children: [`全选可导入（`, D.length, `）`]
            })]
          }), k.map(e => jsxRuntime.jsxs(`div`, {
            style: OverlayRgb2.group,
            children: [jsxRuntime.jsxs(`div`, {
              style: OverlayRgb2.group_head,
              children: [jsxRuntime.jsx(Icon, {
                name: `folder`,
                size: 13,
                style: {
                  color: DESIGN_TOKENS.ink_muted_48
                }
              }), jsxRuntime.jsx(`span`, {
                style: OverlayRgb2.group_path,
                title: e.workspace,
                children: e.workspace
              }), jsxRuntime.jsx(`span`, {
                style: OverlayRgb2.group_count,
                children: e.sessions.length
              }), jsxRuntime.jsx(`span`, {
                style: OverlayRgb2.group_rule
              })]
            }), e.sessions.map(e => jsxRuntime.jsx(DirectoryImportView, {
              row: e,
              checked: E.has(e.id),
              status: d[e.id],
              disabled: m,
              on_toggle: () => function (e) {
                m || l(t => {
                  let n = new Set(t[i]);
                  return n.has(e) ? n.delete(e) : n.add(e), {
                    ...t,
                    [i]: n
                  };
                });
              }(e.id)
            }, e.id))]
          }, e.workspace)), T.truncated && jsxRuntime.jsx(`div`, {
            style: OverlayRgb2.truncated,
            children: `仅显示最近 2000 个会话，请用搜索缩小范围`
          })]
        })]
      }), jsxRuntime.jsxs(`div`, {
        style: OverlayRgb2.footer,
        children: [jsxRuntime.jsx(`div`, {
          style: OverlayRgb2.sel_count,
          children: m ? `正在导入 ${g.done} / ${g.total} · 完成后自动关闭并打开第一个会话` : jsxRuntime.jsxs(jsxRuntime.Fragment, {
            children: [`已选 `, jsxRuntime.jsx(`strong`, {
              children: O
            }), ` 个会话`]
          })
        }), jsxRuntime.jsx(`button`, {
          style: OverlayRgb2.cancel_btn,
          className: `sessionDae-btn sessionDae-btn--ghost`,
          onClick: e,
          disabled: m,
          children: `取消`
        }), jsxRuntime.jsx(`button`, {
          style: OverlayRgb2.import_btn,
          className: `sessionDae-btn sessionDae-btn--primary`,
          onClick: M,
          disabled: m || O === 0,
          children: m ? `导入中…` : O > 0 ? `导入 ${O} 个会话` : `导入会话`
        })]
      })]
    })
  });
}

// ── FunctionDeclaration · WithSourceView
function WithSourceView({
  source: e,
  label: t,
  path: n,
  count: r,
  status: i,
  selected: a,
  disabled: o,
  on_select: s
}) {
  let c = i === `loading` ? `扫描中…` : i === `error` ? `扫描失败` : `${r} 个`;
  return jsxRuntime.jsxs(`button`, {
    role: `tab`,
    "aria-selected": a,
    className: `sessionDae-btn sessionDae-btn--ghost import-source-card`,
    style: {
      ...OverlayRgb2.source_card,
      ...(a ? OverlayRgb2.source_card_selected : {})
    },
    onClick: s,
    disabled: o,
    children: [jsxRuntime.jsxs(`div`, {
      style: OverlayRgb2.source_card_row,
      children: [jsxRuntime.jsx(`span`, {
        style: OverlayRgb2.source_tile,
        children: e === `codex` ? `CX` : `CC`
      }), jsxRuntime.jsx(`span`, {
        style: OverlayRgb2.source_name,
        children: t
      }), jsxRuntime.jsx(`span`, {
        style: OverlayRgb2.source_count,
        children: c
      })]
    }), jsxRuntime.jsx(`div`, {
      style: OverlayRgb2.source_path,
      children: n
    })]
  });
}

// ── VariableDeclaration · OverlayRgb2
export var OverlayRgb2 = {
  overlay: {
    position: `fixed`,
    inset: 0,
    background: `rgba(var(--sessionDae-overlay-rgb), 0.38)`,
    display: `flex`,
    alignItems: `center`,
    justifyContent: `center`,
    zIndex: 220
  },
  dialog: {
    background: DESIGN_TOKENS.surface_pearl,
    borderRadius: 14,
    width: 600,
    maxWidth: `92vw`,
    maxHeight: `85vh`,
    display: `flex`,
    flexDirection: `column`,
    overflow: `hidden`,
    outline: `none`,
    boxShadow: `0 8px 32px rgba(var(--sessionDae-overlay-rgb), 0.16)`
  },
  header: {
    display: `flex`,
    alignItems: `flex-start`,
    justifyContent: `space-between`,
    gap: 16,
    padding: `16px 18px 10px`,
    borderBottom: `1px solid ${DESIGN_TOKENS.divider_soft}`
  },
  title: {
    fontSize: 16,
    fontWeight: 650,
    letterSpacing: `-0.01em`,
    color: DESIGN_TOKENS.ink
  },
  subtitle: {
    fontSize: 12.5,
    color: DESIGN_TOKENS.ink_muted_48,
    marginTop: 3
  },
  close_btn: {
    width: 28,
    height: 28,
    display: `inline-grid`,
    placeItems: `center`,
    flex: `none`
  },
  progress: {
    height: 2,
    background: DESIGN_TOKENS.divider_soft,
    flex: `none`
  },
  progress_bar: {
    height: 2,
    background: DESIGN_TOKENS.primary,
    transition: `width 180ms ease-out`
  },
  sources: {
    display: `flex`,
    gap: 10,
    padding: `12px 18px 4px`
  },
  source_card: {
    flex: 1,
    minWidth: 0,
    display: `flex`,
    flexDirection: `column`,
    alignItems: `stretch`,
    gap: 6,
    padding: `10px 12px`,
    textAlign: `left`,
    border: `1px solid ${DESIGN_TOKENS.hairline}`,
    borderRadius: 10,
    background: DESIGN_TOKENS.surface_pearl,
    color: DESIGN_TOKENS.ink,
    cursor: `pointer`
  },
  source_card_selected: {
    borderColor: DESIGN_TOKENS.primary,
    background: DESIGN_TOKENS.tint,
    boxShadow: `0 0 0 3px rgba(var(--sessionDae-primary-rgb), 0.16)`
  },
  source_card_row: {
    display: `flex`,
    alignItems: `center`,
    gap: 8,
    minWidth: 0
  },
  source_tile: {
    flex: `none`,
    width: 26,
    height: 22,
    display: `grid`,
    placeItems: `center`,
    borderRadius: 6,
    background: DESIGN_TOKENS.surface_chip,
    color: DESIGN_TOKENS.ink_muted_48,
    fontFamily: `'SF Mono', ui-monospace, monospace`,
    fontSize: 10.5,
    fontWeight: 650
  },
  source_name: {
    fontSize: 13,
    fontWeight: 650,
    overflow: `hidden`,
    textOverflow: `ellipsis`,
    whiteSpace: `nowrap`
  },
  source_count: {
    marginLeft: `auto`,
    flex: `none`,
    fontSize: 11,
    fontWeight: 600,
    color: DESIGN_TOKENS.ink_muted_48,
    fontVariantNumeric: `tabular-nums`
  },
  source_path: {
    fontFamily: `'SF Mono', ui-monospace, monospace`,
    fontSize: 11,
    color: DESIGN_TOKENS.faint,
    overflow: `hidden`,
    textOverflow: `ellipsis`,
    whiteSpace: `nowrap`
  },
  search_wrap: {
    padding: `12px 18px 10px`
  },
  search: {
    display: `flex`,
    alignItems: `center`,
    gap: 8,
    height: 34,
    padding: `0 10px`,
    border: `1px solid ${DESIGN_TOKENS.hairline}`,
    borderRadius: 8,
    background: DESIGN_TOKENS.surface_pearl,
    color: DESIGN_TOKENS.ink_muted_48
  },
  search_input: {
    flex: 1,
    border: `none`,
    outline: `none`,
    background: `transparent`,
    color: DESIGN_TOKENS.ink,
    fontSize: 13,
    fontFamily: `inherit`
  },
  list: {
    flex: 1,
    overflowY: `auto`,
    padding: `0 10px 8px`,
    minHeight: 220,
    maxHeight: 420
  },
  select_all: {
    display: `flex`,
    alignItems: `center`,
    gap: 8,
    padding: `8px 8px 6px`,
    cursor: `pointer`,
    position: `sticky`,
    top: 0,
    background: DESIGN_TOKENS.surface_pearl,
    zIndex: 1
  },
  select_all_text: {
    fontSize: 11.5,
    color: DESIGN_TOKENS.ink_muted_48,
    fontWeight: 550
  },
  group: {
    marginBottom: 4
  },
  group_head: {
    display: `flex`,
    alignItems: `center`,
    gap: 7,
    padding: `8px 8px 6px`,
    position: `sticky`,
    top: 28,
    background: DESIGN_TOKENS.surface_pearl,
    zIndex: 1
  },
  group_path: {
    fontFamily: `'SF Mono', ui-monospace, monospace`,
    fontSize: 11.5,
    color: DESIGN_TOKENS.ink_muted_48,
    overflow: `hidden`,
    textOverflow: `ellipsis`,
    whiteSpace: `nowrap`,
    maxWidth: 420
  },
  group_count: {
    fontSize: 10.5,
    color: DESIGN_TOKENS.ink_muted_48,
    fontVariantNumeric: `tabular-nums`
  },
  group_rule: {
    flex: 1,
    height: 1,
    background: DESIGN_TOKENS.divider_soft
  },
  row: {
    display: `flex`,
    alignItems: `flex-start`,
    gap: 10,
    padding: `9px 10px`,
    borderRadius: 8,
    cursor: `pointer`
  },
  row_checked: {
    background: DESIGN_TOKENS.tint
  },
  row_locked: {
    opacity: .55,
    cursor: `default`
  },
  checkbox: {
    width: 16,
    height: 16,
    marginTop: 2,
    flex: `none`,
    borderRadius: 4,
    border: `1.5px solid ${DESIGN_TOKENS.hairline}`,
    background: DESIGN_TOKENS.surface_pearl,
    display: `grid`,
    placeItems: `center`,
    color: DESIGN_TOKENS.on_primary
  },
  checkbox_checked: {
    background: DESIGN_TOKENS.primary,
    borderColor: DESIGN_TOKENS.primary
  },
  row_main: {
    flex: 1,
    minWidth: 0
  },
  row_name: {
    display: `flex`,
    alignItems: `center`,
    gap: 7,
    fontSize: 13,
    fontWeight: 550,
    color: DESIGN_TOKENS.ink
  },
  row_name_text: {
    overflow: `hidden`,
    textOverflow: `ellipsis`,
    whiteSpace: `nowrap`
  },
  row_meta: {
    display: `flex`,
    alignItems: `center`,
    gap: 8,
    marginTop: 2,
    fontSize: 11.5,
    color: DESIGN_TOKENS.ink_muted_48,
    fontVariantNumeric: `tabular-nums`
  },
  meta_sep: {
    width: 2,
    height: 2,
    borderRadius: `50%`,
    background: DESIGN_TOKENS.hairline
  },
  row_id: {
    fontSize: 10.5
  },
  badge_done: {
    fontSize: 10,
    fontWeight: 650,
    padding: `1px 6px`,
    borderRadius: 4,
    background: DESIGN_TOKENS.surface_chip,
    color: DESIGN_TOKENS.ink_muted_48,
    flex: `none`
  },
  badge_warn: {
    fontSize: 10,
    fontWeight: 650,
    padding: `1px 6px`,
    borderRadius: 4,
    background: `rgba(var(--sessionDae-warning-rgb), 0.12)`,
    color: DESIGN_TOKENS.warning,
    flex: `none`
  },
  badge_pending: {
    fontSize: 10,
    fontWeight: 650,
    padding: `1px 6px`,
    borderRadius: 4,
    background: DESIGN_TOKENS.tint,
    color: DESIGN_TOKENS.primary,
    flex: `none`
  },
  badge_ok: {
    fontSize: 10,
    fontWeight: 650,
    padding: `1px 6px`,
    borderRadius: 4,
    background: `rgba(var(--sessionDae-success-rgb), 0.12)`,
    color: DESIGN_TOKENS.success,
    flex: `none`
  },
  badge_error: {
    fontSize: 10,
    fontWeight: 650,
    padding: `1px 6px`,
    borderRadius: 4,
    background: `rgba(var(--sessionDae-error-rgb), 0.12)`,
    color: DESIGN_TOKENS.error,
    flex: `none`
  },
  empty: {
    padding: `40px 20px`,
    textAlign: `center`,
    color: DESIGN_TOKENS.ink_muted_48,
    fontSize: 13
  },
  empty_hint: {
    marginTop: 6,
    fontFamily: `'SF Mono', ui-monospace, monospace`,
    fontSize: 11.5,
    color: DESIGN_TOKENS.faint
  },
  truncated: {
    padding: `8px 10px`,
    fontSize: 11,
    color: DESIGN_TOKENS.ink_muted_48
  },
  error_block: {
    padding: `32px 20px`,
    textAlign: `center`
  },
  error_text: {
    color: DESIGN_TOKENS.error,
    fontSize: 12.5,
    marginBottom: 12
  },
  retry: {
    height: 28,
    fontSize: 12
  },
  footer: {
    display: `flex`,
    alignItems: `center`,
    gap: 10,
    padding: `12px 18px`,
    borderTop: `1px solid ${DESIGN_TOKENS.divider_soft}`
  },
  sel_count: {
    flex: 1,
    fontSize: 12.5,
    color: DESIGN_TOKENS.ink_muted_48,
    fontVariantNumeric: `tabular-nums`
  },
  cancel_btn: {
    height: 32
  },
  import_btn: {
    height: 32
  }
};
