// sessionDae/client/src/modules/entry/part-1.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：entry — 应用入口：Vite 运行时改写后的动态 import、主题变量样式注入与 React 根节点挂载（副作用模块，由 main.ts 引入）。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as ReactDOMClient from "react-dom/client";
import * as jsxRuntime from "react/jsx-runtime";
import { MarkedLexer, MarkedClass, markedDiffChars, markedDiffLines } from "../vendor/marked";
import { useAuthGateStore } from "../auth/part-1.ts";
import { Input20 } from "../auth/part-2.ts";
import { Helper_1360_T } from "../connection/part-2.ts";
import { useDialogStore } from "../dialogs/part-1.ts";
import { Component_1344, GateCheckingSpin_h, GateCheckingSpinner, RetryView } from "../icons/part-3.ts";
import { ApplyThemeToDocument_, ReadUiPrefs_, useUiPrefsUpdateStore } from "../settings/part-1.ts";
import { AppendCssVar_, KebabCase_ } from "../shared/part-1.ts";
import { Helper_602_ix, OverlayRgb_rx } from "../shared/part-2.ts";
import { OverlayRgb_v, Set_Util_1357_S, Util_1357_S } from "../shared/part-5.ts";
import { Helper_143_ea, useConnectionStore } from "../store/part-1.ts";
import { THEMES, THEME_IDS } from "../transcript/part-1.ts";
import { LocalConfigGate } from "../../features/auth/LocalConfigGate.tsx";

// ── VariableDeclaration · codexLogoDataUrl
export var codexLogoDataUrl = `data:image/svg+xml,%3csvg%20height='1em'%20style='flex:none;line-height:1'%20viewBox='0%200%2024%2024'%20width='1em'%20xmlns='http://www.w3.org/2000/svg'%3e%3ctitle%3eCodex%3c/title%3e%3cpath%20d='M19.503%200H4.496A4.496%204.496%200%20000%204.496v15.007A4.496%204.496%200%20004.496%2024h15.007A4.496%204.496%200%200024%2019.503V4.496A4.496%204.496%200%200019.503%200z'%20fill='%23fff'%3e%3c/path%3e%3cpath%20d='M9.064%203.344a4.578%204.578%200%20012.285-.312c1%20.115%201.891.54%202.673%201.275.01.01.024.017.037.021a.09.09%200%2000.043%200%204.55%204.55%200%20013.046.275l.047.022.116.057a4.581%204.581%200%20012.188%202.399c.209.51.313%201.041.315%201.595a4.24%204.24%200%2001-.134%201.223.123.123%200%2000.03.115c.594.607.988%201.33%201.183%202.17.289%201.425-.007%202.71-.887%203.854l-.136.166a4.548%204.548%200%2001-2.201%201.388.123.123%200%2000-.081.076c-.191.551-.383%201.023-.74%201.494-.9%201.187-2.222%201.846-3.711%201.838-1.187-.006-2.239-.44-3.157-1.302a.107.107%200%2000-.105-.024c-.388.125-.78.143-1.204.138a4.441%204.441%200%2001-1.945-.466%204.544%204.544%200%2001-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81%205.81%200%2001-.37-.961%204.582%204.582%200%2001-.014-2.298.124.124%200%2000.006-.056.085.085%200%2000-.027-.048%204.467%204.467%200%2001-1.034-1.651%203.896%203.896%200%2001-.251-1.192%205.189%205.189%200%2001.141-1.6c.337-1.112.982-1.985%201.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098%200%2000.065-.066%204.51%204.51%200%2001.829-1.615%204.535%204.535%200%20011.837-1.388zm3.482%2010.565a.637.637%200%20000%201.272h3.636a.637.637%200%20100-1.272h-3.636zM8.462%209.23a.637.637%200%2000-1.106.631l1.272%202.224-1.266%202.136a.636.636%200%20101.095.649l1.454-2.455a.636.636%200%2000.005-.64L8.462%209.23z'%20fill='url(%23lobe-icons-codex-_R_0_)'%3e%3c/path%3e%3cdefs%3e%3clinearGradient%20gradientUnits='userSpaceOnUse'%20id='lobe-icons-codex-_R_0_'%20x1='12'%20x2='12'%20y1='3'%20y2='21'%3e%3cstop%20stop-color='%23B1A7FF'%3e%3c/stop%3e%3cstop%20offset='.5'%20stop-color='%237A9DFF'%3e%3c/stop%3e%3cstop%20offset='1'%20stop-color='%233941FF'%3e%3c/stop%3e%3c/linearGradient%3e%3c/defs%3e%3c/svg%3e`;

// ── ExpressionStatement · (无)
Object.freeze({
  enabled: !1,
  size: `m`,
  position: null
});

// ── ExpressionStatement · (无)
OverlayRgb_rx.use({
  gfm: !0,
  breaks: !1
}), OverlayRgb_rx.use({
  tokenizer: {
    del() {}
  }
}), OverlayRgb_rx.use({
  tokenizer: {
    url(e) {
      let t = MarkedLexer.prototype.url.call(this, e);
      return t === void 0 ? void 0 : Helper_602_ix(t, this.rules.inline._backpedal);
    }
  }
}), OverlayRgb_rx.use({
  extensions: [{
    name: `mathBlock`,
    level: `block`,
    tokenizer(e) {
      let t = /^ {0,3}\$\$[ \t]*\n?((?:(?!\$\$)(?!\n[ \t]*\n)[\s\S])+?)\n?[ \t]*\$\$[ \t]*(?:\n+|$)/.exec(e);
      return t === null ? void 0 : {
        type: `mathBlock`,
        raw: t[0],
        text: t[1].trim()
      };
    }
  }, {
    name: `mathInline`,
    level: `inline`,
    start(e) {
      let t = e.search(/\$|\\\(|\\\[/);
      return t === -1 ? void 0 : t;
    },
    tokenizer(e) {
      let t;
      if ((t = /^\$\$((?:[^$]|\$(?!\$))+?)\$\$/.exec(e)) !== null || (t = /^\\\[([\s\S]+?)\\\]/.exec(e)) !== null) return {
        type: `mathInline`,
        raw: t[0],
        text: t[1].trim(),
        display: !0
      };
      if ((t = /^\\\(([\s\S]+?)\\\)/.exec(e)) !== null) return {
        type: `mathInline`,
        raw: t[0],
        text: t[1].trim(),
        display: !1
      };
      if ((t = /^\$([^\s$](?:[^$\n]*?[^\s$])?)\$(?![\dA-Za-z_])/.exec(e)) !== null) return {
        type: `mathInline`,
        raw: t[0],
        text: t[1],
        display: !1
      };
    }
  }]
});

// ── IfStatement · (无)
if (Util_1357_S === null && (Set_Util_1357_S(useDialogStore.subscribe(Helper_1360_T)), useConnectionStore.subscribe((e, t) => {
  e.status !== t.status && Helper_1360_T();
}), Helper_1360_T()), typeof document < `u`) {
  if (!document.getElementById(`sessionDae-theme-vars`)) {
    let e = document.createElement(`style`);
    e.id = `sessionDae-theme-vars`, e.textContent = function () {
      let e = [];
      for (let t of THEME_IDS) {
        let n = THEMES[t],
          r = [`/* theme: ${t} */`, `:root[data-theme="${t}"] {`];
        for (let [e, t] of Object.entries(n.shell)) AppendCssVar_(r, `sessionDae-${KebabCase_(e)}`, t);
        for (let [e, t] of Object.entries(n.bubble.roles)) AppendCssVar_(r, `bubble-${KebabCase_(e)}`, t);
        let i = [[`bubble-canvas-background`, n.bubble.canvas.background], [`bubble-canvas-foreground`, n.bubble.canvas.foreground]];
        for (let [e, t] of i) AppendCssVar_(r, e, t);
        for (let [e, t] of Object.entries(n.terminal.ansi)) AppendCssVar_(r, `term-${KebabCase_(e)}`, t);
        let a = [[`term-canvas-background`, n.terminal.canvas.background], [`term-canvas-foreground`, n.terminal.canvas.foreground]];
        for (let [e, t] of a) AppendCssVar_(r, e, t);
        r.push(`}`), e.push(r.join(`
`));
      }
      return e.join(`
`);
    }(), document.head.appendChild(e);
  }
  ApplyThemeToDocument_(ReadUiPrefs_().theme);
}

// ── ExpressionStatement · (无)
import(`../workspace/attachment-upload.ts`).catch(() => {}), ReactDOMClient.createRoot(document.getElementById(`root`)).render(jsxRuntime.jsx(React.StrictMode, {
  children: jsxRuntime.jsxs(GateCheckingSpin_h, {
    children: [jsxRuntime.jsx(function () {
      let e = useAuthGateStore(e => e.state);
      return React.useEffect(() => {
        let e = !1;
        return Helper_143_ea({
          max_attempts: 1 / 0,
          base_delay_ms: 400,
          max_delay_ms: 5e3,
          should_stop: () => e
        }), () => {
          e = !0;
        };
      }, []), e === `local-config` ? jsxRuntime.jsx(LocalConfigGate, {}) : e === `authed` ? jsxRuntime.jsx(Component_1344, {}) : e === `unauthed` ? jsxRuntime.jsx(Input20, {}) : jsxRuntime.jsx(GateCheckingSpinner, {});
    }, {}), jsxRuntime.jsx(function () {
      let e = useUiPrefsUpdateStore(e => e.toasts),
        t = useUiPrefsUpdateStore(e => e.DismissToast);
      return React.useEffect(() => {
        function n(n) {
          if (n.key !== `Escape`) return;
          let r = n.target;
          r && /^(INPUT|TEXTAREA|SELECT)$/.test(r.tagName) || e.length !== 0 && (document.querySelector(`[aria-modal="true"]`) || (n.stopPropagation(), t(e[e.length - 1].id)));
        }
        return window.addEventListener(`keydown`, n, !0), () => window.removeEventListener(`keydown`, n, !0);
      }, [e, t]), e.length === 0 ? null : jsxRuntime.jsx(`div`, {
        style: OverlayRgb_v.container,
        role: `region`,
        "aria-label": `notifications`,
        children: e.map(e => jsxRuntime.jsx(RetryView, {
          toast: e,
          on_dismiss: () => t(e.id)
        }, e.id))
      });
    }, {})]
  })
}));
