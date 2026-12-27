// sessionDae/client/src/modules/sessions/part-2.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：sessions — 会话管理：侧栏会话列表、项目分组、置顶/搜索/折叠、会话头与选项、重命名。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { Icon, WithNameView } from "../icons/part-1.ts";
import { useUiPrefsStore } from "../settings/part-1.ts";
import { PrimaryRgb_bX, SessionCommand_ } from "../settings/part-2.ts";
import { Helper_869_bA, Helper_871_CA, Helper_872_wA, Util_870_SA, Util_870_xA } from "../shared/part-3.ts";
import { ErrorRgb2 } from "../store/part-1.ts";

// ── FunctionDeclaration · WorkspacePane
export function WorkspacePane({
  attachment: e,
  commands: t,
  mode: n,
  change: r,
  editor: i,
  inject: a
}) {
  let o = useUiPrefsStore(e => e.prefs.skill_bar),
    [s, c] = React.useState(Helper_872_wA),
    {
      items: l,
      autoHide: d
    } = React.useMemo(() => s ?? {
      items: [...new Set([...(o?.order ?? []).map(e => `/` + e.replace(/^\//, ``)), ...(o?.texts ?? [])])],
      autoHide: o?.auto_hide === !0
    }, [s, o]),
    f = React.useRef(null),
    [m, h] = React.useState(``),
    [g, _] = React.useState(``),
    [y, b] = React.useState(Helper_871_CA);
  React.useEffect(() => {
    document.body.toggleAttribute(`data-hide-stats`, !y);
  }, [y]);
  let x = s?.bindings ?? [],
    [S, C] = React.useState(``),
    [w, T] = React.useState(0),
    E = React.useRef(null),
    D = React.useRef(null),
    O = React.useRef(null),
    k = React.useRef(null),
    A = React.useRef(null),
    j = React.useId(),
    M = React.useMemo(() => n ? SessionCommand_(t ?? [], l, S) : [], [n, t, l, S]),
    N = Math.min(w, M.length - 1);
  function P(e) {
    e.bindings = (e.bindings ?? x).filter(([t]) => e.items.includes(t)), c(e);
    try {
      localStorage.setItem(Util_870_xA, JSON.stringify(e)), window.dispatchEvent(new Event(Util_870_SA));
    } catch {}
  }
  React.useEffect(() => {
    let e = () => {
        c(Helper_872_wA()), b(Helper_871_CA());
      },
      t = t => {
        t.key && t.key !== Util_870_xA && t.key !== `sessionDae.stats` || e();
      };
    return window.addEventListener(Util_870_SA, e), window.addEventListener(`storage`, t), () => {
      window.removeEventListener(Util_870_SA, e), window.removeEventListener(`storage`, t);
    };
  }, []);
  function ee(e = !0) {
    r(null), e && (n === `insert` ? i.current : E.current)?.focus({
      preventScroll: !0
    });
  }
  React.useLayoutEffect(() => {
    let e = D.current;
    if (!n || !e) return;
    C(``), T(0), O.current?.focus({
      preventScroll: !0
    });
    let t = e.closest(`.sessionDae-composer,.sessionDae-side-composer`),
      i = () => {
        let n = t.getBoundingClientRect().top - 15;
        e.style.maxHeight = Math.max(118, Math.min(310, n)) + `px`, e.classList.toggle(`compact-picker`, n < 155);
      },
      a = t => {
        let n = t.target;
        !e.contains(n) && !E.current?.contains(n) && r(null);
      },
      o = new ResizeObserver(i);
    return i(), o.observe(t), o.observe(document.documentElement), document.addEventListener(`pointerdown`, a, !0), document.addEventListener(`focusin`, a, !0), () => {
      o.disconnect(), document.removeEventListener(`pointerdown`, a, !0), document.removeEventListener(`focusin`, a, !0);
    };
  }, [n, r]);
  function F(e) {
    let t = i.current;
    if (!t || !a?.current) return;
    let n = Helper_869_bA(t.value, t.selectionStart, t.selectionEnd, e);
    t.setSelectionRange(n.start, n.end), a.current(n.insert), t.focus({
      preventScroll: !0
    });
  }
  function te(e, t) {
    let n = l.filter(t => t !== e);
    n.splice(t, 0, e), P({
      items: n,
      autoHide: d
    });
  }
  function ne(e) {
    let t = e.code.replace(/^(Key|Digit)/, ``);
    return (e.metaKey || e.ctrlKey) && /^[A-Z0-9]$/.test(t) ? `⌘` + (e.altKey ? `⌥` : ``) + (e.shiftKey ? `⇧` : ``) + t : ``;
  }
  React.useEffect(() => {
    let e = () => {
        let e = i.current;
        if (!e) return !1;
        let t = document.activeElement?.closest(`.sessionDae-side-chat`),
          n = e.closest(`.sessionDae-side-chat`);
        return t || n ? !!n && n === t : !!e.closest(`.sessionDae-workspace-pane.single,.sessionDae-workspace-pane[data-current=true]`);
      },
      t = () => {
        e() && (i.current?.focus(), r(`insert`));
      },
      n = t => {
        if (!e() || t.repeat || t.defaultPrevented || t.isComposing || document.querySelector(`dialog[open]`)) return;
        let n = x.find(([, e]) => e === ne(t));
        n && n[1] && l.includes(n[0]) && (t.preventDefault(), F(n[0]));
      };
    return document.addEventListener(`sessionDae-open-commands`, t), document.addEventListener(`keydown`, n), () => {
      document.removeEventListener(`sessionDae-open-commands`, t), document.removeEventListener(`keydown`, n);
    };
  });
  function re(e) {
    let t = l.includes(e);
    P({
      items: t ? l.filter(t => t !== e) : [...l, e],
      autoHide: d
    }), t || requestAnimationFrame(() => {
      k.current && (k.current.scrollLeft = k.current.scrollWidth);
    });
  }
  function ie(e) {
    n === `pin` ? (re(e), ee()) : (ee(!1), F(e));
  }
  return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsxs(`div`, {
      className: `quick-row`,
      role: `group`,
      "aria-label": `快捷命令`,
      "data-auto": d,
      children: [e || jsxRuntime.jsx(`strong`, {
        children: `快捷`
      }), jsxRuntime.jsxs(`button`, {
        className: `quick-add`,
        type: `button`,
        ref: E,
        "aria-haspopup": `dialog`,
        "aria-expanded": !!n,
        "aria-controls": n ? j : void 0,
        onClick: () => n ? ee() : r(`pin`),
        children: [jsxRuntime.jsx(WithNameView, {
          name: `plus`,
          size: 13
        }), `常用命令`]
      }), jsxRuntime.jsx(`div`, {
        className: `quick-pins`,
        ref: k,
        children: l.map((e, t) => jsxRuntime.jsxs(`span`, {
          className: `quick-chip`,
          draggable: !0,
          onDragStart: t => {
            t.dataTransfer.setData(`application/x-sessiondae-pin`, e), t.stopPropagation();
          },
          onDragOver: e => {
            e.dataTransfer.types.includes(`application/x-sessiondae-pin`) && (e.preventDefault(), e.stopPropagation());
          },
          onDrop: e => {
            let n = e.dataTransfer.getData(`application/x-sessiondae-pin`);
            l.includes(n) && (e.preventDefault(), e.stopPropagation(), te(n, t));
          },
          children: [jsxRuntime.jsx(`button`, {
            type: `button`,
            title: e,
            onClick: () => F(e),
            children: jsxRuntime.jsx(`span`, {
              className: `clip`,
              children: e
            })
          }), jsxRuntime.jsx(`button`, {
            type: `button`,
            title: `移除快捷命令`,
            "aria-label": `移除 ` + e,
            onClick: () => {
              re(e), E.current?.focus();
            },
            children: jsxRuntime.jsx(WithNameView, {
              name: `x`,
              size: 12
            })
          })]
        }, e))
      })]
    }), jsxRuntime.jsxs(`dialog`, {
      ref: f,
      className: `sessionDae-records sessionDae-quick-prefs`,
      "aria-label": `快捷栏设置`,
      onClose: () => {
        h(``), _(``);
      },
      onKeyDown: e => {
        if (e.stopPropagation(), !m) return;
        if (e.key === `Escape`) {
          e.preventDefault(), h(``);
          return;
        }
        if (e.key === `Meta` || e.key === `Control` || e.key === `Shift` || e.key === `Alt`) return;
        e.preventDefault();
        let t = ne(e.nativeEvent);
        !t || [`⌘K`, `⌘B`, `⌘⇧B`, `⌘N`, `⌘C`, `⌘X`, `⌘V`, `⌘A`, `⌘Z`, `⌘R`, `⌘W`, `⌘T`].includes(t) ? _(`请使用未占用的 ⌘ 或 Ctrl 加字母或数字`) : x.some(([e, n]) => e !== m && n === t) ? _(`该按键已绑定其他命令`) : (P({
          items: l,
          autoHide: d,
          bindings: [...x.filter(([e]) => e !== m), [m, t]]
        }), h(``), _(``));
      },
      children: [jsxRuntime.jsxs(`header`, {
        children: [jsxRuntime.jsx(`strong`, {
          children: `快捷栏设置`
        }), jsxRuntime.jsx(`button`, {
          className: `sessionDae-tool`,
          "aria-label": `关闭快捷栏设置`,
          onClick: () => f.current?.close(),
          children: jsxRuntime.jsx(WithNameView, {
            name: `x`
          })
        })]
      }), jsxRuntime.jsxs(`section`, {
        children: [jsxRuntime.jsxs(`label`, {
          children: [jsxRuntime.jsx(`input`, {
            type: `checkbox`,
            checked: d,
            onChange: e => P({
              items: l,
              autoHide: e.target.checked
            })
          }), `自动隐藏快捷栏`]
        }), jsxRuntime.jsxs(`label`, {
          children: [jsxRuntime.jsx(`input`, {
            type: `checkbox`,
            checked: y,
            onChange: e => {
              b(e.target.checked);
              try {
                localStorage.setItem(`sessionDae.stats`, e.target.checked ? `show` : `hide`), window.dispatchEvent(new Event(Util_870_SA));
              } catch {}
            }
          }), `显示回答耗时和用量`]
        }), l.length === 0 && jsxRuntime.jsx(`p`, {
          children: `在「常用命令」中添加命令后，可设置按键和顺序。`
        }), l.map((e, t) => jsxRuntime.jsxs(`div`, {
          children: [jsxRuntime.jsx(`span`, {
            children: e
          }), jsxRuntime.jsx(`button`, {
            className: `sessionDae-tool`,
            disabled: t === 0,
            onClick: () => te(e, t - 1),
            children: `上移`
          }), jsxRuntime.jsx(`button`, {
            className: `sessionDae-tool`,
            disabled: t === l.length - 1,
            onClick: () => te(e, t + 1),
            children: `下移`
          }), jsxRuntime.jsx(`button`, {
            className: `sessionDae-tool`,
            onClick: () => {
              h(e), _(``);
            },
            children: m === e ? `按下组合键` : x.find(([t]) => t === e)?.[1] || `设置按键`
          }), jsxRuntime.jsx(`button`, {
            className: `sessionDae-tool`,
            "aria-label": `清除 ` + e + ` 的按键`,
            onClick: () => {
              h(``), P({
                items: l,
                autoHide: d,
                bindings: x.filter(([t]) => e !== t)
              });
            },
            children: `清除`
          })]
        }, e)), g && jsxRuntime.jsx(`p`, {
          role: `status`,
          children: g
        }), jsxRuntime.jsx(`p`, {
          children: `⌘ K 搜索会话　⌘ B 切换侧栏　⌘ ⇧ B 切换 btw　⌘ / 常用命令`
        }), jsxRuntime.jsx(`small`, {
          children: `Windows 和 Linux 使用 Ctrl 代替 ⌘。`
        })]
      })]
    }), n && jsxRuntime.jsxs(`div`, {
      className: `quick-panel`,
      role: `dialog`,
      "aria-label": `常用命令`,
      id: j,
      ref: D,
      onKeyDown: e => {
        if (e.stopPropagation(), !(e.nativeEvent.isComposing || e.keyCode === 229) && (e.key === `Escape` && (e.preventDefault(), ee()), e.key === `Enter` && e.target === O.current && M[N] && (e.preventDefault(), ie(M[N].value)), e.key === `ArrowUp` || e.key === `ArrowDown`) && M.length) {
          e.preventDefault();
          let t = (N + (e.key === `ArrowUp` ? -1 : 1) + M.length) % M.length;
          T(t), A.current?.children[t]?.scrollIntoView({
            block: `nearest`
          });
        }
      },
      children: [jsxRuntime.jsxs(`div`, {
        className: `quick-search`,
        children: [jsxRuntime.jsx(WithNameView, {
          name: `search`,
          size: 15
        }), jsxRuntime.jsx(`input`, {
          type: `text`,
          role: `combobox`,
          ref: O,
          "aria-label": `搜索命令，或输入自定义文本`,
          "aria-autocomplete": `list`,
          autoComplete: `off`,
          "aria-expanded": `true`,
          "aria-controls": j + `-list`,
          "aria-activedescendant": j + `-` + N,
          placeholder: `搜索命令，或输入自定义文本…`,
          value: S,
          onChange: e => {
            C(e.target.value), T(0), A.current && (A.current.scrollTop = 0);
          }
        }), jsxRuntime.jsx(`button`, {
          type: `button`,
          "aria-label": `关闭命令面板`,
          onClick: () => ee(),
          children: jsxRuntime.jsx(WithNameView, {
            name: `x`,
            size: 15
          })
        })]
      }), jsxRuntime.jsxs(`div`, {
        className: `quick-heading`,
        children: [`命令 / SKILLS`, jsxRuntime.jsx(`span`, {
          children: n === `pin` ? `点击添加到快捷栏` : `点击填入输入框`
        })]
      }), jsxRuntime.jsx(`div`, {
        className: `quick-results`,
        role: `listbox`,
        "aria-label": `命令列表`,
        ref: A,
        id: j + `-list`,
        children: M.map(({
          value: e,
          desc: t
        }, r) => {
          let i = n === `pin` && l.includes(e),
            a = i ? `已添加，点击移除` : t;
          return jsxRuntime.jsxs(`div`, {
            id: j + `-` + r,
            role: `option`,
            "aria-selected": r === N,
            className: i ? `quick-option pinned` : `quick-option`,
            title: e + ` · ` + a,
            onMouseDown: e => e.preventDefault(),
            onClick: () => ie(e),
            children: [jsxRuntime.jsx(WithNameView, {
              name: i ? `check` : n === `pin` ? `plus` : `right`,
              size: 14
            }), jsxRuntime.jsx(`span`, {
              className: `quick-name clip`,
              children: e
            }), jsxRuntime.jsx(`span`, {
              className: `quick-desc clip`,
              children: a
            })]
          }, e);
        })
      })]
    })]
  });
}

// ── FunctionDeclaration · ProjectRow
export function ProjectRow(e) {
  return jsxRuntime.jsxs(`label`, {
    style: {
      ...PrimaryRgb_bX.row,
      ...(e.selected ? PrimaryRgb_bX.row_selected : {}),
      ...(e.focused ? PrimaryRgb_bX.row_focused : {})
    },
    className: `sessionDae-project-row`,
    "data-project-row": e.path_key,
    children: [jsxRuntime.jsx(`input`, {
      type: `radio`,
      name: `new-session-project`,
      value: e.path_key,
      checked: e.selected,
      onChange: e.on_select,
      onKeyDown: t => {
        t.key === `Enter` && (t.preventDefault(), e.on_select());
      },
      onFocus: e.on_focus,
      onBlur: e.on_blur,
      style: PrimaryRgb_bX.radio_input
    }), jsxRuntime.jsx(`span`, {
      style: {
        ...PrimaryRgb_bX.radio,
        ...(e.selected ? PrimaryRgb_bX.radio_selected : {})
      },
      "aria-hidden": `true`,
      children: e.selected && jsxRuntime.jsx(`span`, {
        style: PrimaryRgb_bX.radio_dot
      })
    }), jsxRuntime.jsxs(`span`, {
      style: PrimaryRgb_bX.row_main,
      children: [jsxRuntime.jsxs(`span`, {
        style: PrimaryRgb_bX.row_name,
        children: [e.name, e.current && jsxRuntime.jsx(`span`, {
          style: PrimaryRgb_bX.badge,
          children: `当前`
        }), e.is_default && jsxRuntime.jsx(`span`, {
          style: PrimaryRgb_bX.default_badge,
          children: `默认`
        })]
      }), jsxRuntime.jsx(`span`, {
        style: PrimaryRgb_bX.row_path,
        title: e.display_path,
        children: e.display_path
      })]
    }), e.meta && jsxRuntime.jsx(`span`, {
      style: PrimaryRgb_bX.row_meta,
      children: e.meta
    })]
  });
}

// ── FunctionDeclaration · SessionOpenView3
export function SessionOpenView3({
  session_name: e,
  info_count: t,
  on_open_info: n,
  node_label: r,
  node_offline: i,
  on_open_drawer: a,
  on_open_drawer_focus_nodes: o,
  on_open_features: s
}) {
  return jsxRuntime.jsxs(`header`, {
    style: ErrorRgb2.root,
    children: [jsxRuntime.jsx(`button`, {
      type: `button`,
      "aria-label": `打开侧栏`,
      style: ErrorRgb2.menu_button,
      onClick: a,
      children: jsxRuntime.jsx(Icon, {
        name: `menu`,
        size: 18
      })
    }), jsxRuntime.jsx(`div`, {
      style: ErrorRgb2.session_name,
      children: e
    }), t > 0 ? jsxRuntime.jsxs(`button`, {
      type: `button`,
      "aria-label": `通知`,
      style: ErrorRgb2.info_badge,
      onClick: n,
      children: [jsxRuntime.jsx(`span`, {
        style: ErrorRgb2.info_dot
      }), jsxRuntime.jsx(`span`, {
        style: ErrorRgb2.info_count,
        children: t
      })]
    }) : null, jsxRuntime.jsx(`button`, {
      type: `button`,
      style: {
        ...ErrorRgb2.node_chip,
        ...(i ? ErrorRgb2.node_chip_offline : {})
      },
      onClick: o ?? a,
      children: r
    }), jsxRuntime.jsx(`button`, {
      type: `button`,
      "aria-label": `会话控件`,
      style: ErrorRgb2.features_button,
      onClick: s,
      children: jsxRuntime.jsx(Icon, {
        name: `more-horizontal`,
        size: 18
      })
    })]
  });
}
