// sessionDae/client/src/modules/composer/part-2.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：composer — 输入与提交：输入框、附件条、模型/推理强度/权限选择器、上下文与 Token 用量表、提交控制与中断。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { Helper_235_nl } from "../i18n/part-1.ts";
import { Icon, WithNameView } from "../icons/part-1.ts";
import { ApiFetch, Helper_82_un, Helper_93_tr, Helper_94_nr, Nodes_214_B } from "../nodes/part-1.ts";
import { usePrimaryRgbStore } from "../nodes/part-2.ts";
import { useUiPrefsUpdateStore } from "../settings/part-1.ts";
import { Helper_629_p5 } from "../shared/part-2.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { Error_, Helper_708_fC, Helper_710_mC, Helper_711_hC, Helper_752_fT, Helper_754_mT, Helper_756_gT, Helper_760_bT, Helper_761_xT, Helper_763_CT, Helper_764_wT, Helper_771_aE, Helper_778_pE, Helper_782_E, Helper_786_xE, Helper_788_CE, Helper_838_ck, OverlayRgb_mk, Util_751_lT, Util_751_uT, Util_777_fE, Util_841_dk, Util_841_fk } from "../shared/part-3.ts";
import { Helper_237_il, WithTeamIdView, useConnectionStore, useModelsStore, useSessionStore, useSetProvidersStore, useTeamsStore } from "../store/part-1.ts";
import { Helper_779_mE } from "../transcript/part-1.ts";
import { FileOpenView } from "../workspace/part-1.ts";

// ── FunctionDeclaration · FileRemoveView
export function FileRemoveView({
  session: e,
  entries: t,
  value: n,
  change: r
}) {
  let [i, a] = React.useState(!1);
  if (!t.length || !n.includes(`#`)) return null;
  let o = Helper_710_mC(n, t);
  if (!o.length) return null;
  let s = i ? o : o.slice(0, 3);
  return jsxRuntime.jsxs(`div`, {
    className: `sessionDae-file-strip`,
    "aria-label": `本次发送的附件`,
    onClick: e => e.stopPropagation(),
    children: [s.map((t, i) => jsxRuntime.jsxs(`span`, {
      className: `sessionDae-file-card`,
      draggable: !!r,
      onDragStart: e => {
        e.stopPropagation(), e.dataTransfer.setData(`application/x-sessiondae-card`, t.id);
      },
      onDragOver: e => {
        e.dataTransfer.types.includes(`application/x-sessiondae-card`) && (e.preventDefault(), e.stopPropagation());
      },
      onDrop: e => {
        let t = e.dataTransfer.getData(`application/x-sessiondae-card`);
        if (!t || !r) return;
        e.preventDefault(), e.stopPropagation();
        let n = o.findIndex(e => e.id === t);
        if (n < 0 || n === i) return;
        let a = o.slice();
        a.splice(i, 0, a.splice(n, 1)[0]), r(a.map(e => `#` + e.filename + ` `).join(``));
      },
      children: [jsxRuntime.jsxs(FileOpenView, {
        target: {
          session: e,
          entry: t
        },
        children: [t.is_image && t.has_thumb ? jsxRuntime.jsx(`img`, {
          alt: ``,
          src: Helper_82_un(Helper_708_fC(e, t.id) + `&thumb=1`)
        }) : jsxRuntime.jsx(FileKindView, {
          entry: t
        }), jsxRuntime.jsx(`span`, {
          children: t.display_name
        }), jsxRuntime.jsx(`small`, {
          children: Helper_711_hC(t.size)
        })]
      }), r && jsxRuntime.jsx(`button`, {
        type: `button`,
        className: `sessionDae-file-remove`,
        "aria-label": `移除 ` + t.display_name,
        title: `从草稿移除`,
        onClick: () => r(function (e, t) {
          return e.replace(/#([^\s#]+) ?/g, (e, n) => n === t ? `` : e);
        }(n, t.filename)),
        children: jsxRuntime.jsx(WithNameView, {
          name: `x`,
          size: 14
        })
      })]
    }, t.id)), o.length > 3 && jsxRuntime.jsx(`button`, {
      type: `button`,
      className: `sessionDae-file-fold`,
      "aria-expanded": i,
      "aria-label": i ? `收起附件` : `展开另外 ` + (o.length - 3) + ` 个附件`,
      onClick: () => a(!i),
      children: i ? `收起` : `+` + (o.length - 3)
    })]
  });
}

// ── FunctionDeclaration · FileKindView
function FileKindView({
  entry: e
}) {
  let t = /\.([a-z0-9]{1,5})$/i.exec(e.display_name)?.[1].toUpperCase() ?? `FILE`;
  return jsxRuntime.jsx(`span`, {
    className: `sessionDae-file-kind`,
    "data-type": t,
    "aria-hidden": `true`,
    children: t
  });
}

// ── FunctionDeclaration · EffortPicker
function EffortPicker({
  value: e,
  options: t,
  choose: n,
  disabled: r,
  side: i
}) {
  let a = React.useRef(null),
    [o, s] = React.useState(!1),
    c = [...new Set(t)],
    l = i ? `btw 思考强度` : `思考强度`;
  return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`button`, {
      type: `button`,
      className: `sessionDae-chip__select`,
      "aria-label": l + ` · ` + e,
      title: l,
      "aria-haspopup": `dialog`,
      "aria-expanded": o,
      disabled: r,
      onClick: e => {
        let t = a.current,
          n = e.currentTarget.getBoundingClientRect(),
          r = n.top > innerHeight - n.bottom;
        t.style.top = r ? `auto` : n.bottom + 6 + `px`, t.style.bottom = r ? innerHeight - n.top + 6 + `px` : `auto`, t.style.right = Math.max(8, Math.min(innerWidth - n.right, innerWidth - 200)) + `px`, t.style.maxHeight = Math.max(100, (r ? n.top : innerHeight - n.bottom) - 16) + `px`, t.showModal(), s(!0), t.querySelector(`[aria-pressed="true"]`)?.focus();
      }
    }), jsxRuntime.jsx(`dialog`, {
      ref: a,
      className: `sessionDae-model-picker sessionDae-effort-picker`,
      "aria-label": l,
      onClose: () => {
        s(!1);
      },
      onClick: e => {
        e.target === e.currentTarget && e.currentTarget.close();
      },
      onKeyDown: e => {
        if (e.stopPropagation(), ![`ArrowDown`, `ArrowUp`].includes(e.key)) return;
        e.preventDefault();
        let t = [...e.currentTarget.querySelectorAll(`button`)];
        t[(t.indexOf(document.activeElement) + (e.key === `ArrowDown` ? 1 : -1) + t.length) % t.length]?.focus();
      },
      children: jsxRuntime.jsxs(`div`, {
        className: `sessionDae-model-body`,
        children: [jsxRuntime.jsx(`header`, {
          children: `思考强度`
        }), jsxRuntime.jsx(`div`, {
          className: `sessionDae-model-list`,
          children: c.map(t => jsxRuntime.jsxs(`button`, {
            type: `button`,
            "aria-pressed": t === e,
            disabled: r,
            onClick: () => {
              a.current?.close(), t !== e && n(t);
            },
            children: [jsxRuntime.jsx(`span`, {
              children: t
            }), t === e && jsxRuntime.jsx(WithNameView, {
              name: `check`,
              size: 15
            })]
          }, t))
        })]
      })
    })]
  });
}

// ── FunctionDeclaration · Helper_753_pT
export function Helper_753_pT(e) {
  let t = e.context_tokens == null && e.context_limit == null,
    n = Helper_754_mT(e.context_tokens),
    r = Helper_754_mT(e.effective_window),
    i = Helper_754_mT(e.context_limit),
    a = r > 0 && i > 0 && r >= i,
    o = r > 0 && !a,
    s = o ? r : i,
    c = s > 0,
    l = c ? n / s : 0,
    u = Math.round(l * 1e3) / 10,
    d = Helper_752_fT(n),
    f = c ? Helper_752_fT(s) : `?`,
    p = c ? Math.max(s - n, 0) : null,
    m = Helper_754_mT(e.cache_read),
    h = Helper_754_mT(e.cache_creation),
    g = Helper_754_mT(e.input_tokens),
    _ = m + h + g,
    v = _ > 0,
    y = v ? Math.round(m / _ * 1e3) / 10 : 0,
    b = a ? null : e.context_health;
  return {
    used: n,
    limit: s,
    ratio: l,
    percent: u,
    is_limit_known: c,
    used_label: d,
    limit_label: f,
    main_label: t ? `—` : `${d} / ${f}`,
    remaining_label: p === null ? null : Helper_752_fT(p),
    percent_label: t ? `—` : c ? `${u.toFixed(1)}%` : `Unknown`,
    compact_label: function (e, t, n) {
      return t ? Helper_756_gT(n) ? n?.breaker_tripped ? `Collapse failed · autocompact resumed` : `Collapse erroring · may overflow` : e < Util_751_lT ? `No compact warning` : e < Util_751_uT ? `Context getting high` : `Compact likely soon` : `Limit unknown`;
    }(l, c, b),
    bar_color: function (e, t) {
      return t ? e < Util_751_lT ? DESIGN_TOKENS.success : e < Util_751_uT ? DESIGN_TOKENS.warning : DESIGN_TOKENS.error : DESIGN_TOKENS.ink_muted_48;
    }(l, c),
    uses_effective_window: o,
    collapse_health_label: Error_(b),
    collapse_unhealthy: Helper_756_gT(b),
    has_cache_data: v,
    cache_hit_rate: y,
    cache_read_label: Helper_752_fT(m),
    cache_creation_label: Helper_752_fT(h),
    input_tokens_label: Helper_752_fT(g),
    cache_hit_rate_label: v ? `${y.toFixed(1)}%` : `—`
  };
}

// ── FunctionDeclaration · ModelPicker
export function ModelPicker({
  options: e,
  current: t,
  recent: n,
  disabled: r,
  choose: i,
  side: a
}) {
  let o = React.useRef(null),
    s = React.useRef(null),
    [c, l] = React.useState(!1),
    [d, f] = React.useState(!1),
    [m, h] = React.useState(``),
    g = new Map(e.map(e => [e.id, e])),
    _ = Helper_763_CT(e, n),
    y = d ? [...g.keys()].filter(e => e.toLowerCase().includes(m.trim().toLowerCase())) : _;
  return React.useLayoutEffect(() => {
    let e = s.current,
      t = o.current;
    if (!c || !e || !t) return;
    e.open || e.showModal();
    function n() {
      if (!e || !t) return;
      let n = t.getBoundingClientRect(),
        r = n.top > innerHeight - n.bottom;
      e.style.left = Math.max(8, Math.min(n.left, innerWidth - e.offsetWidth - 8)) + `px`, e.style.maxHeight = Math.min(390, (r ? n.top : innerHeight - n.bottom) - 16) + `px`, e.style.top = r ? `auto` : n.bottom + 6 + `px`, e.style.bottom = r ? innerHeight - n.top + 6 + `px` : `auto`;
    }
    return n(), e.querySelector(d ? `input` : `.sessionDae-model-list button`)?.focus(), window.addEventListener(`resize`, n), () => window.removeEventListener(`resize`, n);
  }, [c, d]), jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`button`, {
      type: `button`,
      className: `sessionDae-chip__select`,
      ref: o,
      "aria-label": a ? `btw模型` : `Model`,
      title: a?.title ?? (r ? `Please login to view models` : t),
      "aria-haspopup": `dialog`,
      "aria-expanded": c,
      disabled: r,
      onClick: () => {
        h(``), f(!_.length), l(!0);
      }
    }), jsxRuntime.jsx(`dialog`, {
      ref: s,
      className: `sessionDae-model-picker`,
      "aria-label": `选择模型`,
      onClose: () => l(!1),
      onClick: e => {
        e.target === e.currentTarget && e.currentTarget.close();
      },
      onKeyDown: e => {
        if (e.stopPropagation(), e.key !== `ArrowDown` && e.key !== `ArrowUp`) return;
        e.preventDefault();
        let t = Array.from(e.currentTarget.querySelectorAll(`button:enabled`)),
          n = t.indexOf(document.activeElement);
        t[n < 0 ? 0 : (n + (e.key === `ArrowDown` ? 1 : -1) + t.length) % t.length]?.focus();
      },
      children: jsxRuntime.jsxs(`div`, {
        className: `sessionDae-model-body`,
        children: [d ? jsxRuntime.jsx(`input`, {
          type: `search`,
          "aria-label": `搜索模型`,
          placeholder: `搜索模型`,
          value: m,
          onChange: e => h(e.target.value)
        }) : jsxRuntime.jsxs(`header`, {
          children: [jsxRuntime.jsx(WithNameView, {
            name: `history`,
            size: 14
          }), `最近使用`]
        }), jsxRuntime.jsxs(`div`, {
          className: `sessionDae-model-list`,
          children: [a && !m && jsxRuntime.jsxs(`button`, {
            type: `button`,
            disabled: !a.target,
            "aria-pressed": a.following,
            title: a.target || `不同提供商`,
            onClick: () => {
              s.current?.close(), i(``);
            },
            children: [jsxRuntime.jsx(`span`, {
              children: `跟随主会话`
            }), a.following && jsxRuntime.jsx(WithNameView, {
              name: `check`,
              size: 15
            })]
          }), y.map(e => {
            let n = g.get(e)?.context_length;
            return jsxRuntime.jsxs(`button`, {
              type: `button`,
              "aria-pressed": !a?.following && e === t,
              title: e,
              onClick: () => {
                s.current?.close(), (a?.following || e !== t) && i(e);
              },
              children: [jsxRuntime.jsx(`span`, {
                children: e
              }), !!n && jsxRuntime.jsx(`small`, {
                children: Helper_752_fT(n)
              }), !a?.following && e === t && jsxRuntime.jsx(WithNameView, {
                name: `check`,
                size: 15
              })]
            }, e);
          }), !y.length && jsxRuntime.jsx(`header`, {
            children: `没有匹配的模型`
          })]
        }), _.length > 0 && g.size > _.length && jsxRuntime.jsxs(`button`, {
          type: `button`,
          className: `sessionDae-model-more`,
          onClick: () => {
            h(``), f(!d);
          },
          children: [d ? `返回最近使用` : `更多模型`, jsxRuntime.jsx(WithNameView, {
            name: d ? `history` : `search`,
            size: 14
          })]
        })]
      })
    })]
  });
}

// ── FunctionDeclaration · ModelSettingsView
export function ModelSettingsView({
  session: e,
  parent: t,
  busy: n,
  connected: r,
  draft: i,
  edit: a
}) {
  let {
      id: o
    } = e,
    s = i ? {
      ...e.features,
      model: i.model || e.features.model,
      effort: i.effort || e.features.effort
    } : e.features,
    c = useSessionStore(e => e.sessions.find(e => e.id === t)?.features);
  useModelsStore(e => e.models);
  let l = Helper_235_nl(Helper_237_il([], s.provider)),
    d = Helper_629_p5(l.find(e => e.id === s.model)?.reasoning?.supported_efforts ?? null),
    [f, m] = React.useState(() => i ? !i.model : (Helper_93_tr(o, `model`) ?? (c?.model === s.model ? `follow` : `manual`)) === `follow`),
    h = n || !r || e.status === `stopped` || e.status === `suspended`,
    g = React.useRef(``);
  function _(e, n) {
    !h && o !== t && useConnectionStore.getState().Send({
      type: `feature`,
      feature: e,
      value: n,
      session_id: o
    });
  }
  let y = c?.provider === s.provider ? c?.model : void 0;
  React.useEffect(() => {
    !f || !y || y === s.model || !r ? g.current = `` : h || g.current === y || (g.current = y, _(`model`, y));
  }, [y, f, s.model, h, r, o]);
  let b = `sessionDae.side.models.` + s.provider + `.recent`,
    [x, S] = React.useState(() => {
      try {
        let e = JSON.parse(localStorage.getItem(b) || `[]`);
        return Array.isArray(e) ? e.filter(e => typeof e == `string`) : [];
      } catch {
        return [];
      }
    }),
    C = f && y === s.model;
  return jsxRuntime.jsxs(`div`, {
    className: `side-settings`,
    "aria-label": `当前btw设置`,
    children: [jsxRuntime.jsxs(`div`, {
      className: `side-model`,
      children: [jsxRuntime.jsx(`span`, {
        className: `sessionDae-chip__name`,
        children: Helper_764_wT(s.model)
      }), jsxRuntime.jsx(WithNameView, {
        name: `down`,
        size: 11
      }), jsxRuntime.jsx(ModelPicker, {
        options: Helper_760_bT(l, s.model),
        current: s.model,
        recent: x,
        disabled: h,
        side: {
          following: C,
          target: y,
          title: n ? `回答完成后可切换模型` : s.model
        },
        choose: e => {
          if (m(!e), a) a({
            model: e || void 0
          });else if (Helper_94_nr(o, `model`, e ? `manual` : `follow`), e) {
            let t = Helper_763_CT(l, [e, ...x]);
            S(t);
            try {
              localStorage.setItem(b, JSON.stringify(t));
            } catch {}
            e !== s.model && _(`model`, e);
          }
        }
      })]
    }), jsxRuntime.jsxs(`div`, {
      className: `side-effort`,
      children: [jsxRuntime.jsx(`span`, {
        children: s.effort
      }), jsxRuntime.jsx(WithNameView, {
        name: `down`,
        size: 11
      }), jsxRuntime.jsx(EffortPicker, {
        side: !0,
        disabled: h,
        value: s.effort,
        options: d,
        choose: e => a ? a({
          effort: e
        }) : _(`effort`, e)
      })]
    })]
  });
}

// ── FunctionDeclaration · FileUpload_
export function FileUpload_(e) {
  let t = String(e?.model_id ?? ``),
    n = Helper_771_aE(Number(e?.image_count)),
    r = Number.isFinite(e?.accepted_count) && e.accepted_count > 0 ? Math.floor(e.accepted_count) : 0,
    i = typeof e?.first_name == `string` && e.first_name !== `` ? e.first_name : null;
  return r === 0 ? n === 1 ? `${t} 不支持图片输入，${i == null ? `1 张图片未上传` : `${i}未上传`}` : `${t} 不支持图片输入，${n} 张图片未上传` : n === 1 ? `${t} 不支持图片输入。${r} 个文件已上传，1 张图片未上传` : `${t} 不支持图片输入。${r} 个文件已上传，${n} 张图片未上传`;
}

// ── FunctionDeclaration · Helper_780_hE
function Helper_780_hE(e) {
  let t = e.textParts.join(``),
    n = e.thinkingParts.join(``);
  return t.length === 0 && n.length === 0 ? null : {
    kind: `group`,
    key: Util_777_fE,
    closingUserId: null,
    firstIndex: e.firstIndex ?? e.lastIndex,
    lastIndex: e.lastIndex,
    text: t,
    thinking: n,
    ...(e.thinkingStreaming ? {
      isStreaming: !0
    } : {}),
    ...(e.thinkingStartMs == null ? {} : {
      thinkingStartMs: e.thinkingStartMs
    })
  };
}

// ── FunctionDeclaration · Helper_781_gE
export function Helper_781_gE(e, t) {
  let n, r;
  t !== null && Helper_782_E(t.records, e) ? (n = t.completedItems, r = t.state, Helper_779_mE(e, t.records.length, r, n)) : (n = [], r = {
    textParts: [],
    thinkingParts: [],
    firstIndex: null,
    lastIndex: 0,
    lastId: ``,
    textChunkBytes: 0,
    fenceCount: 0,
    chunkEndsAtNewline: !1,
    thinkingStreaming: !1,
    thinkingStartMs: null
  }, Helper_779_mE(e, 0, r, n));
  let i = Helper_780_hE(r);
  return {
    items: i === null ? [...n] : [...n, i],
    cache: {
      records: e,
      completedItems: n,
      state: r
    }
  };
}

// ── FunctionDeclaration · Helper_783_vE
export function Helper_783_vE(e, t, n, r) {
  let i = e.textParts.join(``),
    a = e.thinkingParts.join(``);
  (i.length > 0 || a.length > 0) && t.push({
    kind: `group`,
    key: n,
    closingUserId: r,
    firstIndex: e.firstIndex ?? e.lastIndex,
    lastIndex: e.lastIndex,
    text: i,
    thinking: a,
    ...(e.thinkingStreaming && e.thinkingStartMs != null ? {
      thinkingStartMs: e.thinkingStartMs
    } : {})
  }), e.textParts = [], e.thinkingParts = [], e.firstIndex = null, e.lastIndex = 0, e.lastId = ``, e.textChunkBytes = 0, e.fenceCount = 0, e.chunkEndsAtNewline = !1, e.thinkingStreaming = !1, e.thinkingStartMs = null;
}

// ── FunctionDeclaration · Helper_784_yE
function Helper_784_yE(e, t, n = ``) {
  let r = e.textParts.join(``),
    i = e.thinkingParts.join(``);
  (r.length > 0 || i.length > 0) && t.push({
    kind: `group`,
    key: `group:chunk:${e.lastId}${n}`,
    closingUserId: null,
    firstIndex: e.firstIndex ?? e.lastIndex,
    lastIndex: e.lastIndex,
    text: r,
    thinking: i,
    ...(e.thinkingStreaming && e.thinkingStartMs != null ? {
      thinkingStartMs: e.thinkingStartMs
    } : {})
  }), e.textParts = [], e.thinkingParts = [], e.firstIndex = null, e.lastIndex = 0, e.lastId = ``, e.textChunkBytes = 0, e.chunkEndsAtNewline = !1;
}

// ── FunctionDeclaration · Helper_785_bE
export function Helper_785_bE(e, t, n = ``) {
  return e.textChunkBytes < 8192 || e.fenceCount % 2 != 0 || e.textChunkBytes < 16384 && !e.chunkEndsAtNewline ? !1 : (Helper_784_yE(e, t, n), !0);
}

// ── FunctionDeclaration · Helper_787_SE
export function Helper_787_SE(e, t, n, r, i, a) {
  let o = 0;
  for (let i of Helper_786_xE(r)) e.firstIndex === null && (e.firstIndex = n), e.lastIndex = n, e.lastId = Helper_778_pE(n, a), e.textParts.push(i), e.textChunkBytes += i.length, e.fenceCount += Helper_788_CE(i), e.chunkEndsAtNewline = i.endsWith(`
`), Helper_785_bE(e, t, `:${o + 1}`) && (o += 1);
  i.length > 0 && (e.firstIndex === null && (e.firstIndex = n), e.lastIndex = n, e.lastId = Helper_778_pE(n, a), e.thinkingParts.push(i), e.chunkEndsAtNewline = i.endsWith(`
`), Helper_785_bE(e, t, `:${o + 1}`) && (o += 1));
}

// ── FunctionDeclaration · Input3
export function Input3({
  session: e
}) {
  let [t, n] = React.useState(!1),
    r = useConnectionStore(e => e.Send),
    i = Nodes_214_B(t => t.events_.get(e.id)),
    [a, o] = React.useState(() => Date.now());
  React.useEffect(() => {
    let e = setInterval(() => o(Date.now()), Util_841_fk);
    return () => clearInterval(e);
  }, []);
  let s = React.useMemo(() => Helper_838_ck(i ?? Util_841_dk, a), [i, a]),
    c = Helper_753_pT({
      context_tokens: e.contextTokens,
      context_limit: e.contextLimit,
      effective_window: s?.effective_window ?? null,
      context_health: s,
      cache_read: e.cacheRead,
      cache_creation: e.cacheCreation,
      input_tokens: e.inputTokens
    }),
    l = c.is_limit_known ? Math.min(c.percent, 100) : 0,
    d = c.is_limit_known && c.ratio > .85;
  return jsxRuntime.jsxs(`div`, {
    style: {
      position: `relative`
    },
    children: [jsxRuntime.jsxs(`div`, {
      style: OverlayRgb_mk.container,
      onClick: () => n(!t),
      title: `Context: ${c.main_label}`,
      children: [jsxRuntime.jsx(`div`, {
        style: OverlayRgb_mk.bar_bg,
        children: jsxRuntime.jsx(`div`, {
          style: {
            ...OverlayRgb_mk.bar_fill,
            width: `${l}%`,
            background: c.bar_color,
            ...(d ? {
              animation: `ctx-blink 1s ease-in-out infinite`
            } : {})
          }
        })
      }), jsxRuntime.jsxs(`span`, {
        style: {
          ...OverlayRgb_mk.label,
          color: c.bar_color
        },
        children: [c.main_label, c.has_cache_data && jsxRuntime.jsxs(`span`, {
          style: {
            color: DESIGN_TOKENS.ink_muted_48,
            marginLeft: 4
          },
          children: [`· 缓存 `, c.cache_hit_rate_label]
        })]
      })]
    }), t && jsxRuntime.jsxs(`div`, {
      style: OverlayRgb_mk.detail_popup,
      children: [jsxRuntime.jsxs(`div`, {
        style: OverlayRgb_mk.detail_row,
        children: [jsxRuntime.jsx(`span`, {
          style: {
            color: DESIGN_TOKENS.ink_muted_48
          },
          children: `Context used`
        }), jsxRuntime.jsx(`span`, {
          style: {
            color: DESIGN_TOKENS.ink
          },
          children: c.main_label
        })]
      }), c.remaining_label && jsxRuntime.jsxs(`div`, {
        style: OverlayRgb_mk.detail_row,
        children: [jsxRuntime.jsx(`span`, {
          style: {
            color: DESIGN_TOKENS.ink_muted_48
          },
          children: `Remaining`
        }), jsxRuntime.jsx(`span`, {
          style: {
            color: DESIGN_TOKENS.ink
          },
          children: c.remaining_label
        })]
      }), jsxRuntime.jsxs(`div`, {
        style: OverlayRgb_mk.detail_row,
        children: [jsxRuntime.jsx(`span`, {
          style: {
            color: DESIGN_TOKENS.ink_muted_48
          },
          children: `Usage`
        }), jsxRuntime.jsx(`span`, {
          style: {
            color: c.bar_color
          },
          children: c.percent_label
        })]
      }), jsxRuntime.jsxs(`div`, {
        style: OverlayRgb_mk.detail_row,
        children: [jsxRuntime.jsx(`span`, {
          style: {
            color: DESIGN_TOKENS.ink_muted_48
          },
          children: `Compact`
        }), jsxRuntime.jsx(`span`, {
          style: {
            color: c.collapse_unhealthy ? DESIGN_TOKENS.error : c.bar_color
          },
          children: c.compact_label
        })]
      }), c.uses_effective_window && s != null && jsxRuntime.jsxs(`div`, {
        style: OverlayRgb_mk.detail_row,
        children: [jsxRuntime.jsx(`span`, {
          style: {
            color: DESIGN_TOKENS.ink_muted_48
          },
          children: `有效窗口`
        }), jsxRuntime.jsxs(`span`, {
          style: {
            color: DESIGN_TOKENS.ink
          },
          children: [Helper_752_fT(s.effective_window), jsxRuntime.jsxs(`span`, {
            style: {
              color: DESIGN_TOKENS.ink_muted_48
            },
            children: [` / 原始 `, Helper_752_fT(s.raw_window)]
          })]
        })]
      }), c.collapse_health_label != null && jsxRuntime.jsxs(`div`, {
        style: OverlayRgb_mk.detail_row,
        children: [jsxRuntime.jsx(`span`, {
          style: {
            color: DESIGN_TOKENS.ink_muted_48
          },
          children: `Collapse`
        }), jsxRuntime.jsx(`span`, {
          style: {
            color: c.collapse_unhealthy ? DESIGN_TOKENS.error : DESIGN_TOKENS.ink
          },
          children: c.collapse_health_label
        })]
      }), c.has_cache_data && jsxRuntime.jsxs(jsxRuntime.Fragment, {
        children: [jsxRuntime.jsxs(`div`, {
          style: OverlayRgb_mk.detail_row,
          children: [jsxRuntime.jsx(`span`, {
            style: {
              color: DESIGN_TOKENS.ink_muted_48
            },
            children: `缓存命中率`
          }), jsxRuntime.jsx(`span`, {
            style: {
              color: DESIGN_TOKENS.ink
            },
            children: c.cache_hit_rate_label
          })]
        }), jsxRuntime.jsxs(`div`, {
          style: OverlayRgb_mk.detail_row,
          children: [jsxRuntime.jsx(`span`, {
            style: {
              color: DESIGN_TOKENS.ink_muted_48
            },
            children: `├ 命中(read)`
          }), jsxRuntime.jsx(`span`, {
            style: {
              color: DESIGN_TOKENS.ink
            },
            children: c.cache_read_label
          })]
        }), jsxRuntime.jsxs(`div`, {
          style: OverlayRgb_mk.detail_row,
          children: [jsxRuntime.jsx(`span`, {
            style: {
              color: DESIGN_TOKENS.ink_muted_48
            },
            children: `├ 写入(creation)`
          }), jsxRuntime.jsx(`span`, {
            style: {
              color: DESIGN_TOKENS.ink
            },
            children: c.cache_creation_label
          })]
        }), jsxRuntime.jsxs(`div`, {
          style: OverlayRgb_mk.detail_row,
          children: [jsxRuntime.jsx(`span`, {
            style: {
              color: DESIGN_TOKENS.ink_muted_48
            },
            children: `└ 新输入(input)`
          }), jsxRuntime.jsx(`span`, {
            style: {
              color: DESIGN_TOKENS.ink
            },
            children: c.input_tokens_label
          })]
        })]
      }), e.costUsd > 0 && jsxRuntime.jsxs(`div`, {
        style: OverlayRgb_mk.detail_row,
        children: [jsxRuntime.jsx(`span`, {
          style: {
            color: DESIGN_TOKENS.ink_muted_48
          },
          children: `Cost`
        }), jsxRuntime.jsxs(`span`, {
          style: {
            color: DESIGN_TOKENS.ink
          },
          children: [`$`, e.costUsd < 0.001 ? e.costUsd.toFixed(6) : e.costUsd.toFixed(4)]
        })]
      }), jsxRuntime.jsx(`button`, {
        style: OverlayRgb_mk.compact_btn,
        onClick: function () {
          r({
            type: `feature`,
            feature: `compact`,
            session_id: e.id
          }), n(!1);
        },
        children: `Compact Now`
      })]
    }), jsxRuntime.jsx(`style`, {
      children: `
        @keyframes ctx-blink {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.4; }
        }
      `
    })]
  });
}

// ── FunctionDeclaration · FeatureRow
export function FeatureRow({
  session: e,
  compact: t,
  hide_context: n
}) {
  let r = useConnectionStore(e => e.Send),
    i = e.features,
    a = e.cliBackendId === `pi`,
    o = useSetProvidersStore(e => e.providers),
    s = Helper_237_il(o, i.provider),
    c = Helper_235_nl(s),
    l = s.length === 0,
    d = Helper_629_p5(c.find(e => e.id === i.model)?.reasoning?.supported_efforts ?? null),
    f = Helper_761_xT(c, i.model),
    m = Helper_760_bT(c, i.model),
    h = `sessionDae.models.` + i.provider,
    [, g] = React.useState(0),
    _ = function (e) {
      try {
        let t = JSON.parse(localStorage.getItem(h + e) || `[]`);
        return Array.isArray(t) ? t.filter(e => typeof e == `string`) : [];
      } catch {
        return [];
      }
    }(`.recent.v2`),
    [y, b] = React.useState(!1),
    [x, S] = React.useState({
      phase: `idle`
    }),
    C = useUiPrefsUpdateStore(e => e.ShowToast),
    w = usePrimaryRgbStore(e => e.SetDraftPreview),
    T = React.useRef(!0);
  React.useEffect(() => (T.current = !0, () => {
    T.current = !1;
  }), []);
  async function E() {
    S({
      phase: `fetching_scrollback`
    });
    let t = ``;
    try {
      let n = await ApiFetch(`/api/feedback/scrollback-tail?${new URLSearchParams({
        session_id: e.id
      })}`);
      if (!T.current) return;
      if (n.ok) {
        let e = await n.json();
        t = typeof e.tail == `string` ? e.tail : ``;
      } else {
        C(`error`, `获取终端回滚内容失败`), S({
          phase: `idle`
        });
        return;
      }
    } catch {
      if (!T.current) return;
      C(`error`, `获取终端回滚内容失败`), S({
        phase: `idle`
      });
      return;
    }
    S({
      phase: `previewing_scrollback`,
      tail: t
    });
  }
  async function D(t) {
    if (!t || !t.trim()) C(`error`, `没有可提交的终端输出`), S({
      phase: `idle`
    });else {
      S({
        phase: `analyzing`,
        tail: t
      });
      try {
        let n = await ApiFetch(`/api/feedback/analyze`, {
          method: `POST`,
          headers: {
            "Content-Type": `application/json`
          },
          body: JSON.stringify({
            description: `Feedback conversation session — see terminal output for context.`,
            env_info: {
              session_id: e.id,
              session_name: e.name
            },
            scrollback_tail: t
          })
        });
        if (!T.current) return;
        if (!n.ok) {
          let e = await n.json().catch(() => ({}));
          throw Error(e.error || `HTTP ${n.status}`);
        }
        let r = await n.json();
        if (!T.current) return;
        w({
          title: r.title || ``,
          body: r.body || ``,
          solution: r.solution || ``,
          session_id: e.id
        }), S({
          phase: `idle`
        });
      } catch (e) {
        if (!T.current) return;
        C(`error`, `LLM 分析失败: ${e.message}`, {
          on_retry: () => {
            S({
              phase: `previewing_scrollback`,
              tail: t
            });
          }
        }), S({
          phase: `previewing_scrollback`,
          tail: t
        });
      }
    }
  }
  let O = useTeamsStore(t => t.teams.find(t => t.status === `active` && (t.member_sessions || []).some(t => t.session_id === e.id)) || null),
    k = !!O && O.lead_session_id === e.id,
    A = useTeamsStore(e => O ? (e.tasks_by_team[O.id] || []).length : 0);
  function j(t) {
    (function (e, t) {
      try {
        localStorage.setItem(h + e, JSON.stringify(t));
      } catch {}
      g(e => e + 1);
    })(`.recent.v2`, Helper_763_CT(m, [t, ..._])), r({
      type: `feature`,
      feature: `model`,
      value: t,
      session_id: e.id
    });
  }
  function M(t) {
    r({
      type: `feature`,
      feature: `effort`,
      value: t,
      session_id: e.id
    });
  }
  return t ? jsxRuntime.jsxs(`div`, {
    className: `sessionDae-feature-row`,
    style: OverlayRgb_Tk.bar,
    children: [e.agent && jsxRuntime.jsx(`span`, {
      style: OverlayRgb_Tk.agent_badge,
      children: function (e) {
        let t = e.split(/[-_]/);
        return t.length === 1 ? e.slice(0, 2).toUpperCase() : t.map(e => e.charAt(0).toUpperCase()).join(``);
      }(e.agent)
    }), O && jsxRuntime.jsxs(`button`, {
      style: OverlayRgb_Tk.tasks_btn,
      onClick: () => b(!0),
      title: `Team Tasks (${O.name})`,
      children: [`T`, A > 0 ? A : ``]
    }), e.feedback === !0 && jsxRuntime.jsx(`button`, {
      style: OverlayRgb_Tk.tasks_btn,
      onClick: E,
      title: `提交反馈`,
      disabled: x.phase !== `idle`,
      children: x.phase === `idle` ? jsxRuntime.jsx(Icon, {
        name: `feedback`,
        size: 13
      }) : `...`
    }), jsxRuntime.jsxs(`div`, {
      className: `sessionDae-chip`,
      style: {
        ...OverlayRgb_Tk.chip,
        flexShrink: 1,
        minWidth: 120
      },
      title: l ? `Please login to view models` : f.tooltip,
      children: [jsxRuntime.jsx(`span`, {
        "aria-hidden": `true`,
        className: `sessionDae-chip__glyph`,
        children: jsxRuntime.jsx(Icon, {
          name: `cube`,
          size: 12
        })
      }), jsxRuntime.jsx(`span`, {
        "aria-hidden": `true`,
        className: `sessionDae-chip__name`,
        children: Helper_764_wT(f.label || `Model`)
      }), f.context_label && jsxRuntime.jsx(`span`, {
        "aria-hidden": `true`,
        className: `sessionDae-chip__meta`,
        children: f.context_label
      }), jsxRuntime.jsx(`span`, {
        "aria-hidden": `true`,
        className: `sessionDae-chip__chev`,
        children: jsxRuntime.jsx(WithNameView, {
          name: `down`,
          size: 11
        })
      }), jsxRuntime.jsx(ModelPicker, {
        options: m,
        current: i.model,
        recent: _,
        disabled: l,
        choose: j
      }, e.id)]
    }), !a && jsxRuntime.jsxs(`div`, {
      className: `sessionDae-chip`,
      style: OverlayRgb_Tk.chip,
      title: `思考强度`,
      children: [jsxRuntime.jsx(`span`, {
        "aria-hidden": `true`,
        className: `sessionDae-chip__glyph`,
        children: jsxRuntime.jsx(Icon, {
          name: `gauge`,
          size: 12
        })
      }), jsxRuntime.jsx(`span`, {
        "aria-hidden": `true`,
        className: `sessionDae-chip__label`,
        children: `Effort`
      }), jsxRuntime.jsx(`span`, {
        "aria-hidden": `true`,
        className: `sessionDae-chip__value`,
        children: i.effort
      }), jsxRuntime.jsx(`span`, {
        "aria-hidden": `true`,
        className: `sessionDae-chip__chev`,
        children: jsxRuntime.jsx(WithNameView, {
          name: `down`,
          size: 11
        })
      }), jsxRuntime.jsx(EffortPicker, {
        value: i.effort,
        options: d,
        choose: M
      })]
    }), n === !0 ? null : jsxRuntime.jsx(Input3, {
      session: e
    }), y && O && jsxRuntime.jsx(WithTeamIdView, {
      team_id: O.id,
      is_lead: k,
      on_close: () => b(!1)
    })]
  }) : jsxRuntime.jsxs(`div`, {
    style: OverlayRgb_wk.bar,
    children: [jsxRuntime.jsxs(`div`, {
      style: OverlayRgb_wk.controls,
      children: [e.agent && jsxRuntime.jsxs(jsxRuntime.Fragment, {
        children: [jsxRuntime.jsx(`span`, {
          style: OverlayRgb_wk.agent_badge,
          children: e.agent
        }), jsxRuntime.jsx(`span`, {
          style: {
            color: DESIGN_TOKENS.hairline
          },
          children: `|`
        })]
      }), o.length > 1 && !a && jsxRuntime.jsxs(`div`, {
        style: OverlayRgb_wk.control_group,
        children: [jsxRuntime.jsx(`label`, {
          style: OverlayRgb_wk.control_label,
          children: `API`
        }), jsxRuntime.jsx(`select`, {
          style: OverlayRgb_wk.select,
          className: `sessionDae-select`,
          value: i.provider || o[0]?.id || ``,
          onChange: t => function (t) {
            r({
              type: `feature`,
              feature: `provider`,
              value: t,
              session_id: e.id
            });
          }(t.target.value),
          children: o.map(e => jsxRuntime.jsx(`option`, {
            value: e.id,
            children: e.name
          }, e.id))
        })]
      }), jsxRuntime.jsxs(`div`, {
        style: OverlayRgb_wk.control_group,
        children: [jsxRuntime.jsx(`label`, {
          style: OverlayRgb_wk.control_label,
          children: `Model`
        }), jsxRuntime.jsx(`select`, {
          style: OverlayRgb_wk.select,
          className: `sessionDae-select`,
          value: i.model,
          onChange: e => j(e.target.value),
          children: s.length === 0 ? jsxRuntime.jsx(`option`, {
            value: i.model,
            children: i.model
          }) : Helper_760_bT(c, i.model).map(e => jsxRuntime.jsxs(`option`, {
            value: e.id,
            children: [e.id, e.context_length ? ` · ${Helper_752_fT(e.context_length)}` : ``]
          }, e.id))
        })]
      }), jsxRuntime.jsxs(`div`, {
        style: OverlayRgb_wk.control_group,
        children: [jsxRuntime.jsx(`label`, {
          style: OverlayRgb_wk.control_label,
          children: `Thinking`
        }), jsxRuntime.jsx(`span`, {
          style: OverlayRgb_wk.thinking_badge,
          title: `Thinking mode (set at session creation)`,
          children: i.thinking
        })]
      }), !a && jsxRuntime.jsxs(`div`, {
        style: OverlayRgb_wk.control_group,
        children: [jsxRuntime.jsx(`label`, {
          style: OverlayRgb_wk.control_label,
          children: `Effort`
        }), jsxRuntime.jsx(`select`, {
          style: OverlayRgb_wk.select,
          className: `sessionDae-select`,
          value: i.effort,
          onChange: e => M(e.target.value),
          children: d.map(e => jsxRuntime.jsx(`option`, {
            value: e,
            children: e
          }, e))
        })]
      }), jsxRuntime.jsx(`button`, {
        style: OverlayRgb_wk.compact_btn,
        className: `sessionDae-btn`,
        onClick: function () {
          r({
            type: `feature`,
            feature: `compact`,
            session_id: e.id
          });
        },
        title: `Compact context`,
        children: `Compact`
      }), O && jsxRuntime.jsxs(`button`, {
        style: OverlayRgb_wk.tasks_btn,
        className: `sessionDae-btn`,
        onClick: () => b(!0),
        title: `Team Tasks (${O.name})`,
        children: [`Tasks`, A > 0 ? ` (${A})` : ``]
      }), e.feedback === !0 && jsxRuntime.jsx(`button`, {
        style: OverlayRgb_wk.tasks_btn,
        className: `sessionDae-btn`,
        onClick: E,
        title: `提交反馈 — 生成 GitHub Issue 草稿`,
        disabled: x.phase !== `idle`,
        children: x.phase === `idle` ? `提交反馈` : x.phase === `analyzing` ? `分析中...` : `加载中...`
      })]
    }), n === !0 ? null : jsxRuntime.jsx(Input3, {
      session: e
    }), y && O && jsxRuntime.jsx(WithTeamIdView, {
      team_id: O.id,
      is_lead: k,
      on_close: () => b(!1)
    }), (x.phase === `previewing_scrollback` || x.phase === `analyzing`) && jsxRuntime.jsx(SendDeleteView, {
      tail: x.tail,
      is_analyzing: x.phase === `analyzing`,
      on_confirm: e => D(e),
      on_cancel: () => S({
        phase: `idle`
      })
    })]
  });
}

// ── FunctionDeclaration · SendDeleteView
function SendDeleteView(e) {
  let [t, n] = React.useState(e.tail);
  return React.useEffect(() => {
    n(e.tail);
  }, [e.tail]), jsxRuntime.jsx(`div`, {
    style: OverlayRgb_Ck.overlay,
    onClick: t => {
      t.target === t.currentTarget && e.on_cancel();
    },
    children: jsxRuntime.jsxs(`div`, {
      style: OverlayRgb_Ck.card,
      role: `dialog`,
      "aria-modal": `true`,
      children: [jsxRuntime.jsx(`h3`, {
        style: OverlayRgb_Ck.title,
        children: `确认终端回滚内容`
      }), jsxRuntime.jsx(`p`, {
        style: OverlayRgb_Ck.hint,
        children: `以下内容将发送至 LLM 生成 Issue 草稿。请检查并删除任何敏感信息。`
      }), jsxRuntime.jsx(`textarea`, {
        style: OverlayRgb_Ck.textarea,
        value: t,
        onChange: e => n(e.target.value),
        rows: 12,
        disabled: e.is_analyzing
      }), jsxRuntime.jsxs(`div`, {
        style: OverlayRgb_Ck.btn_row,
        children: [jsxRuntime.jsx(`button`, {
          style: OverlayRgb_Ck.btn_secondary,
          className: `sessionDae-btn`,
          onClick: e.on_cancel,
          disabled: e.is_analyzing,
          children: `取消`
        }), jsxRuntime.jsx(`button`, {
          style: {
            ...OverlayRgb_Ck.btn_primary,
            opacity: e.is_analyzing ? .5 : 1
          },
          className: `sessionDae-btn`,
          onClick: () => e.on_confirm(t),
          disabled: e.is_analyzing,
          children: e.is_analyzing ? `分析中...` : `确认并生成草稿`
        })]
      })]
    })
  });
}

// ── VariableDeclaration · OverlayRgb_Ck, OverlayRgb_wk, OverlayRgb_Tk
var OverlayRgb_Ck = {
    overlay: {
      position: `fixed`,
      inset: 0,
      background: `rgba(var(--sessionDae-overlay-rgb), 0.5)`,
      display: `flex`,
      alignItems: `center`,
      justifyContent: `center`,
      zIndex: 9e3
    },
    card: {
      background: DESIGN_TOKENS.surface_pearl,
      color: DESIGN_TOKENS.ink,
      borderRadius: 12,
      padding: 24,
      width: `90%`,
      maxWidth: 640,
      maxHeight: `80vh`,
      overflowY: `auto`,
      boxShadow: `0 8px 32px rgba(var(--sessionDae-overlay-rgb), 0.4)`,
      border: `1px solid ${DESIGN_TOKENS.hairline}`
    },
    title: {
      margin: 0,
      fontSize: 16,
      fontWeight: 600,
      marginBottom: 4
    },
    hint: {
      margin: 0,
      fontSize: 12,
      color: DESIGN_TOKENS.ink_muted_48,
      marginBottom: 12
    },
    textarea: {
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
    btn_row: {
      display: `flex`,
      gap: 8,
      justifyContent: `flex-end`,
      marginTop: 12
    },
    btn_primary: {
      padding: `8px 16px`,
      background: DESIGN_TOKENS.primary,
      border: `none`,
      borderRadius: 8,
      color: DESIGN_TOKENS.on_primary,
      fontSize: 13,
      cursor: `pointer`
    },
    btn_secondary: {
      padding: `8px 16px`,
      background: `transparent`,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 8,
      color: DESIGN_TOKENS.ink,
      fontSize: 13,
      cursor: `pointer`
    }
  },
  OverlayRgb_wk = {
    bar: {
      display: `flex`,
      alignItems: `center`,
      justifyContent: `space-between`,
      padding: `4px 12px`,
      background: DESIGN_TOKENS.canvas_parchment,
      borderBottom: `1px solid ${DESIGN_TOKENS.hairline}`,
      flexShrink: 0,
      gap: 12
    },
    controls: {
      display: `flex`,
      alignItems: `center`,
      gap: 10,
      flexWrap: `wrap`
    },
    toggle_btn: {
      padding: `3px 10px`,
      borderRadius: 6,
      fontSize: 11,
      fontWeight: 500,
      cursor: `pointer`,
      border: `1px solid`,
      transition: `all 0.15s ease`
    },
    toggle_on: {
      background: `rgba(var(--sessionDae-primary-rgb), 0.10)`,
      borderColor: DESIGN_TOKENS.primary,
      color: DESIGN_TOKENS.primary
    },
    toggle_off: {
      background: `rgba(var(--sessionDae-scrim-rgb), 0.03)`,
      borderColor: DESIGN_TOKENS.hairline,
      color: DESIGN_TOKENS.ink_muted_48
    },
    control_group: {
      display: `flex`,
      alignItems: `center`,
      gap: 4
    },
    control_label: {
      fontSize: 11,
      color: DESIGN_TOKENS.ink_muted_48
    },
    select: {
      padding: `2px 6px`,
      background: DESIGN_TOKENS.surface_pearl,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 6,
      color: DESIGN_TOKENS.ink,
      fontSize: 11,
      outline: `none`,
      cursor: `pointer`
    },
    compact_btn: {
      padding: `3px 10px`,
      background: `rgba(var(--sessionDae-warning-rgb), 0.10)`,
      border: `1px solid ${DESIGN_TOKENS.warning}`,
      borderRadius: 6,
      color: DESIGN_TOKENS.warning,
      fontSize: 11,
      fontWeight: 500,
      cursor: `pointer`
    },
    thinking_badge: {
      padding: `2px 8px`,
      background: `rgba(var(--sessionDae-primary-rgb), 0.08)`,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 6,
      color: DESIGN_TOKENS.primary,
      fontSize: 11
    },
    agent_badge: {
      padding: `2px 8px`,
      background: `rgba(var(--sessionDae-purple-rgb), 0.10)`,
      border: `1px solid rgba(var(--sessionDae-purple-rgb), 0.32)`,
      borderRadius: 6,
      color: DESIGN_TOKENS.purple,
      fontWeight: 500,
      fontSize: 11,
      whiteSpace: `nowrap`
    },
    tasks_btn: {
      padding: `3px 10px`,
      background: `rgba(var(--sessionDae-primary-rgb), 0.08)`,
      border: `1px solid rgba(var(--sessionDae-primary-rgb), 0.30)`,
      borderRadius: 6,
      color: DESIGN_TOKENS.primary,
      fontSize: 11,
      fontWeight: 500,
      cursor: `pointer`
    }
  },
  OverlayRgb_Tk = {
    bar: {
      display: `flex`,
      alignItems: `center`,
      padding: 0,
      height: `100%`,
      flex: `0 1 auto`,
      minWidth: 0,
      gap: 8,
      overflow: `hidden`
    },
    chip: {
      position: `relative`,
      flexShrink: 0
    },
    toggle_btn: {
      width: 26,
      height: 26,
      padding: 0,
      borderRadius: 7,
      fontSize: 11,
      fontWeight: 700,
      cursor: `pointer`,
      border: `1px solid`,
      lineHeight: 1,
      flexShrink: 0
    },
    agent_badge: {
      display: `inline-flex`,
      alignItems: `center`,
      height: 22,
      padding: `0 6px`,
      background: `rgba(var(--sessionDae-purple-rgb), 0.10)`,
      border: `1px solid rgba(var(--sessionDae-purple-rgb), 0.32)`,
      borderRadius: 6,
      color: DESIGN_TOKENS.purple,
      fontWeight: 600,
      fontSize: 9,
      whiteSpace: `nowrap`,
      flexShrink: 0
    },
    tasks_btn: {
      display: `inline-flex`,
      alignItems: `center`,
      height: 26,
      padding: `0 8px`,
      fontSize: 10,
      fontWeight: 600,
      background: `rgba(var(--sessionDae-primary-rgb), 0.08)`,
      border: `1px solid rgba(var(--sessionDae-primary-rgb), 0.30)`,
      borderRadius: 7,
      color: DESIGN_TOKENS.primary,
      cursor: `pointer`,
      whiteSpace: `nowrap`,
      flexShrink: 0
    }
  };
