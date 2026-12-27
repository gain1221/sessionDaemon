// sessionDae/client/src/modules/workspace/pdf-preview.ts
// @ts-nocheck —— 模块内部使用宽松类型。
//
// 工作区 PDF 预览（懒加载 chunk）：pdfjs-dist 渲染、cmap 字符映射、worker 装配。

import { Icon } from "../icons/part-1.ts";
import { UI_THEME_TOKENS } from "../transcript/part-1.ts";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import PDF_WORKER_URL from "pdfjs-dist/build/pdf.worker.min.mjs?url";

const PDF_CMAP_BASE_URL = "/pdfjs/cmaps/";

var pdfWorkerUrlSrc = PDF_WORKER_URL,
  Const_0 = 4194304,
  Const_1 = 4096;
function Helper_2(e, t, n, r) {
  let {
      number: i,
      width: a,
      zoom: o,
      annotationMode: s,
      pixelRatio: u
    } = n,
    d = !1,
    f,
    p;
  return r(`loading`), async function () {
    let n = await e.getPage(i);
    if (d) return;
    f = n;
    let m = f.getViewport({
        scale: 1
      }),
      h = a / m.width * o / 100,
      g = f.getViewport({
        scale: h
      }),
      {
        width: _,
        height: v
      } = g;
    if (!Number.isFinite(_ * v) || _ <= 0 || v <= 0) throw Error(`Invalid page size`);
    let y = Math.min(u || 1, Const_1 / Math.max(_, v), Math.sqrt(Const_0 / (_ * v)));
    t.width = Math.max(1, Math.floor(_ * y)), t.height = Math.max(1, Math.floor(v * y)), t.style.width = _ + `px`, t.style.height = v + `px`, p = f.render({
      canvas: t,
      viewport: g,
      annotationMode: s,
      transform: [t.width / _, 0, 0, t.height / v, 0, 0]
    }), await p.promise, d || r(`ready`);
  }().catch(() => {
    d || r(`error`);
  }), () => {
    d = !0, p?.cancel(), f?.cleanup(), t.width = t.height = 0;
  };
}
var Const_3 = 50,
  Const_4 = 300,
  pdfCmapLoaders = (() => {
  // PDF 字符映射表（cmap）：静态资源位于 client/public/pdfjs/cmaps/（由 scripts/sync-assets.mjs 从 pdfjs-dist 复制）。
  // pdfjs 的 CMapReaderFactory 以 "/node_modules/pdfjs-dist/cmaps/<name>.bcmap" 为 key 取 loader，
  // 这里用 Proxy 把 key 映射为 {"<PDF_CMAP_BASE_URL><name>.bcmap"} 的 URL 取值函数。
  const prefix = "/node_modules/pdfjs-dist/cmaps/";
  return new Proxy({}, {
    get(_target, prop) {
      if (typeof prop !== "string" || !prop.startsWith(prefix) || !prop.endsWith(".bcmap")) return undefined;
      const name = prop.slice(prefix.length, -".bcmap".length);
      return async () => `${PDF_CMAP_BASE_URL}${name}.bcmap`;
    },
  });
})();
function WorkspacePdfPreview({
  bytes: e
}) {
  let [t, n] = React.useState(null);
  return React.useEffect(() => {
    n(null);
    let t = new AbortController(),
      {
        signal: i
      } = t,
      a;
    return async function () {
      let {
        getDocument: t,
        GlobalWorkerOptions: o,
        AnnotationMode: l
      } = await preloadDeps_(async () => {
        let {
          getDocument: e,
          GlobalWorkerOptions: t,
          AnnotationMode: n
        } = await import("pdfjs-dist");
        return {
          getDocument: e,
          GlobalWorkerOptions: t,
          AnnotationMode: n
        };
      }, []);
      if (i.aborted) return;
      if (o.workerSrc = pdfWorkerUrlSrc, a = t({
        data: e.slice(),
        isEvalSupported: !1,
        enableXfa: !1,
        useWorkerFetch: !1,
        canvasMaxAreaInBytes: Const_0 * 4,
        verbosity: 0,
        CMapReaderFactory: class {
          async fetch({
            name: e
          }) {
            let t = pdfCmapLoaders[`/node_modules/pdfjs-dist/cmaps/${e}.bcmap`];
            if (!t) throw Error(`Missing PDF character map`);
            let n = await t(),
              r = await fetch(n, {
                signal: i
              });
            if (!r.ok) throw Error(`PDF character map unavailable`);
            return {
              cMapData: new Uint8Array(await r.arrayBuffer()),
              isCompressed: !0
            };
          }
        }
      }), i.aborted) {
        await a.destroy();
        return;
      }
      let u = await a.promise;
      i.aborted || n({
        bytes: e,
        pdf: u,
        annotationMode: l.DISABLE
      });
    }().catch(t => {
      i.aborted || n({
        bytes: e,
        error: t?.name === `PasswordException` ? `此 PDF 已加密，请下载原件后打开。` : `无法预览此 PDF，请下载原件后查看。`
      });
    }), () => {
      t.abort(), a?.destroy().catch(() => {});
    };
  }, [e]), t?.bytes === e ? `error` in t ? jsxRuntime.jsx(`div`, {
    className: `sessionDae-pdf-message`,
    role: `alert`,
    children: t.error
  }) : jsxRuntime.jsx(PdfMessage_, {
    pdf: t.pdf,
    annotationMode: t.annotationMode
  }) : jsxRuntime.jsx(`div`, {
    className: `sessionDae-pdf-message`,
    role: `status`,
    children: `正在打开 PDF…`
  });
}
function PdfMessage_({
  pdf: e,
  annotationMode: t
}) {
  let [n, r] = React.useState(1),
    [s, c] = React.useState(100),
    [l, m] = React.useState(0),
    [h, g] = React.useState(`loading`),
    _ = React.useRef(null),
    v = React.useRef(null);
  React.useLayoutEffect(() => {
    let e = new ResizeObserver(([e]) => m(Math.floor(e.contentRect.width)));
    return e.observe(_.current), () => e.disconnect();
  }, []), React.useLayoutEffect(() => {
    _.current.scrollTo(0, 0);
  }, [n]), React.useLayoutEffect(() => {
    let r = v.current;
    if (!(l <= 0)) return Helper_2(e, r, {
      number: n,
      width: l,
      zoom: s,
      annotationMode: t,
      pixelRatio: window.devicePixelRatio
    }, g);
  }, [e, t, n, l, s]);
  let y = t => r(n => Math.max(1, Math.min(n + t, e.numPages))),
    b = e => c(t => Math.max(Const_3, Math.min(t + e, Const_4)));
  return jsxRuntime.jsxs(`section`, {
    style: {
      fontFamily: UI_THEME_TOKENS.fontFamilyUi
    },
    className: `sessionDae-pdf`,
    "aria-label": `PDF 预览`,
    onKeyDown: function (t) {
      if (!(t.altKey || t.metaKey || t.ctrlKey || t.nativeEvent.isComposing)) {
        switch (t.key) {
          case `PageUp`:
          case `ArrowLeft`:
            y(-1);
            break;
          case `PageDown`:
          case `ArrowRight`:
            y(1);
            break;
          case `Home`:
            r(1);
            break;
          case `End`:
            r(e.numPages);
            break;
          case `-`:
            b(-25);
            break;
          case `+`:
          case `=`:
            b(25);
            break;
          case `0`:
            c(100);
            break;
          default:
            return;
        }
        t.preventDefault(), t.stopPropagation();
      }
    },
    children: [jsxRuntime.jsxs(`div`, {
      className: `pdf-controls`,
      children: [jsxRuntime.jsxs(`div`, {
        role: `group`,
        "aria-label": `翻页`,
        children: [jsxRuntime.jsx(`button`, {
          type: `button`,
          "aria-label": `上一页`,
          title: `上一页`,
          disabled: n === 1,
          onClick: () => y(-1),
          children: jsxRuntime.jsx(Icon, {
            name: `chevron-left`
          })
        }), jsxRuntime.jsxs(`span`, {
          "aria-live": `polite`,
          "aria-atomic": `true`,
          children: [`第 `, n, ` / `, e.numPages, ` 页`]
        }), jsxRuntime.jsx(`button`, {
          type: `button`,
          "aria-label": `下一页`,
          title: `下一页`,
          disabled: n === e.numPages,
          onClick: () => y(1),
          children: jsxRuntime.jsx(Icon, {
            name: `chevron-right`
          })
        })]
      }), jsxRuntime.jsxs(`div`, {
        role: `group`,
        "aria-label": `缩放`,
        children: [jsxRuntime.jsx(`button`, {
          type: `button`,
          "aria-label": `缩小`,
          title: `缩小`,
          disabled: s === Const_3,
          onClick: () => b(-25),
          children: `−`
        }), jsxRuntime.jsxs(`button`, {
          type: `button`,
          className: `pdf-fit`,
          "aria-label": `适合宽度，当前 ${s}%`,
          title: `适合宽度`,
          onClick: () => c(100),
          children: [s, `%`]
        }), jsxRuntime.jsx(`button`, {
          type: `button`,
          "aria-label": `放大`,
          title: `放大`,
          disabled: s === Const_4,
          onClick: () => b(25),
          children: jsxRuntime.jsx(Icon, {
            name: `plus`
          })
        })]
      })]
    }), jsxRuntime.jsxs(`div`, {
      className: `pdf-view`,
      children: [jsxRuntime.jsx(`div`, {
        className: `pdf-scroll`,
        ref: _,
        tabIndex: 0,
        "aria-label": `PDF 页面`,
        role: `region`,
        "aria-busy": h === `loading`,
        children: jsxRuntime.jsx(`canvas`, {
          ref: v,
          role: `img`,
          "aria-label": `PDF 第 ${n} 页`,
          style: {
            visibility: h === `ready` ? `visible` : `hidden`
          }
        })
      }), h === `loading` && jsxRuntime.jsxs(`div`, {
        className: `sessionDae-pdf-message`,
        role: `status`,
        children: [`正在加载第 `, n, ` 页…`]
      }), h === `error` && jsxRuntime.jsx(`div`, {
        className: `sessionDae-pdf-message`,
        role: `alert`,
        children: `无法预览此页，请下载原件后查看。`
      })]
    })]
  });
}

export { WorkspacePdfPreview };
