// sessionDae/client/src/modules/icons/part-1.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：icons — 图标与图形：SVG 图标注册表、图标组件（Icon）与欢迎插图。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { PurpleRgb_J } from "../shared/part-6.ts";
import { Helper_660_w7, OverlayRgb_E9, OverlayRgb_T9, OverlayRgb_aS, OverlayRgb_eS, OverlayRgb_iS, OverlayRgb_nS, OverlayRgb_rS, OverlayRgb_tS } from "../assistant/part-1.ts";
import { Assistant_659_b7, Assistant_659_v7, Assistant_659_x7, Assistant_659_y7 } from "../assistant/part-4.ts";
import { GearAvatarInitial_t6 } from "../auth/part-1.ts";
import { ICON_REGISTRY, ICON_VIEWBOX } from "../feedback/part-1.ts";
import { OverlayRgb2 } from "../importer/part-1.ts";
import { Helper_80_cn } from "../nodes/part-1.ts";
import { ICON_PATHS } from "../settings/part-1.ts";
import { Helper_368_ug } from "../shared/part-1.ts";
import { CompanionGoldRgb, Util_530_f3, Util_530_p3, Util_612_gx, Util_612_hx } from "../shared/part-2.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { Helper_847_yk, OverlayRgb_hk, Util_688_S } from "../shared/part-3.ts";
import { OverlayRgb3 } from "../store/part-1.ts";
import { TokView } from "../transcript/part-1.ts";
import { FilePreview2, FilePreview_yw, Helper_732_fw } from "../workspace/part-1.ts";

// ── FunctionDeclaration · Component_6
export function Component_6() {
  return jsxRuntime.jsxs(`svg`, {
    xmlns: `http://www.w3.org/2000/svg`,
    className: `welcome-art`,
    viewBox: `0 0 324 128`,
    fill: `none`,
    "aria-hidden": `true`,
    focusable: `false`,
    children: [jsxRuntime.jsxs(`defs`, {
      children: [jsxRuntime.jsxs(`linearGradient`, {
        id: `wc-face`,
        x1: `0`,
        y1: `0`,
        x2: `.85`,
        y2: `1`,
        children: [jsxRuntime.jsx(`stop`, {
          stopColor: `var(--hero-light)`
        }), jsxRuntime.jsx(`stop`, {
          offset: `1`,
          stopColor: `var(--blue)`
        })]
      }), jsxRuntime.jsxs(`linearGradient`, {
        id: `wc-sheet`,
        x1: `0`,
        y1: `0`,
        x2: `1`,
        y2: `1`,
        children: [jsxRuntime.jsx(`stop`, {
          stopColor: `var(--surface)`
        }), jsxRuntime.jsx(`stop`, {
          offset: `1`,
          stopColor: `var(--accent-bg)`
        })]
      })]
    }), jsxRuntime.jsxs(`g`, {
      fill: `var(--muted)`,
      children: [jsxRuntime.jsx(`circle`, {
        cx: `32`,
        cy: `51`,
        r: `.85`,
        opacity: `0.02`
      }), jsxRuntime.jsx(`circle`, {
        cx: `32`,
        cy: `63`,
        r: `.85`,
        opacity: `0.04`
      }), jsxRuntime.jsx(`circle`, {
        cx: `32`,
        cy: `75`,
        r: `.85`,
        opacity: `0.02`
      }), jsxRuntime.jsx(`circle`, {
        cx: `45`,
        cy: `39`,
        r: `.85`,
        opacity: `0.03`
      }), jsxRuntime.jsx(`circle`, {
        cx: `45`,
        cy: `51`,
        r: `.85`,
        opacity: `0.07`
      }), jsxRuntime.jsx(`circle`, {
        cx: `45`,
        cy: `63`,
        r: `.85`,
        opacity: `0.08`
      }), jsxRuntime.jsx(`circle`, {
        cx: `45`,
        cy: `75`,
        r: `.85`,
        opacity: `0.07`
      }), jsxRuntime.jsx(`circle`, {
        cx: `45`,
        cy: `87`,
        r: `.85`,
        opacity: `0.03`
      }), jsxRuntime.jsx(`circle`, {
        cx: `58`,
        cy: `39`,
        r: `.85`,
        opacity: `0.07`
      }), jsxRuntime.jsx(`circle`, {
        cx: `58`,
        cy: `51`,
        r: `.85`,
        opacity: `0.10`
      }), jsxRuntime.jsx(`circle`, {
        cx: `58`,
        cy: `63`,
        r: `.85`,
        opacity: `0.12`
      }), jsxRuntime.jsx(`circle`, {
        cx: `58`,
        cy: `75`,
        r: `.85`,
        opacity: `0.10`
      }), jsxRuntime.jsx(`circle`, {
        cx: `58`,
        cy: `87`,
        r: `.85`,
        opacity: `0.07`
      }), jsxRuntime.jsx(`circle`, {
        cx: `71`,
        cy: `27`,
        r: `.85`,
        opacity: `0.04`
      }), jsxRuntime.jsx(`circle`, {
        cx: `71`,
        cy: `39`,
        r: `.85`,
        opacity: `0.10`
      }), jsxRuntime.jsx(`circle`, {
        cx: `71`,
        cy: `51`,
        r: `.85`,
        opacity: `0.14`
      }), jsxRuntime.jsx(`circle`, {
        cx: `71`,
        cy: `63`,
        r: `.85`,
        opacity: `0.15`
      }), jsxRuntime.jsx(`circle`, {
        cx: `71`,
        cy: `75`,
        r: `.85`,
        opacity: `0.14`
      }), jsxRuntime.jsx(`circle`, {
        cx: `71`,
        cy: `87`,
        r: `.85`,
        opacity: `0.10`
      }), jsxRuntime.jsx(`circle`, {
        cx: `71`,
        cy: `99`,
        r: `.85`,
        opacity: `0.04`
      }), jsxRuntime.jsx(`circle`, {
        cx: `84`,
        cy: `27`,
        r: `.85`,
        opacity: `0.07`
      }), jsxRuntime.jsx(`circle`, {
        cx: `84`,
        cy: `39`,
        r: `.85`,
        opacity: `0.13`
      }), jsxRuntime.jsx(`circle`, {
        cx: `84`,
        cy: `51`,
        r: `.85`,
        opacity: `0.16`
      }), jsxRuntime.jsx(`circle`, {
        cx: `84`,
        cy: `63`,
        r: `.85`,
        opacity: `0.18`
      }), jsxRuntime.jsx(`circle`, {
        cx: `84`,
        cy: `75`,
        r: `.85`,
        opacity: `0.16`
      }), jsxRuntime.jsx(`circle`, {
        cx: `84`,
        cy: `87`,
        r: `.85`,
        opacity: `0.13`
      }), jsxRuntime.jsx(`circle`, {
        cx: `84`,
        cy: `99`,
        r: `.85`,
        opacity: `0.07`
      }), jsxRuntime.jsx(`circle`, {
        cx: `97`,
        cy: `27`,
        r: `.85`,
        opacity: `0.09`
      }), jsxRuntime.jsx(`circle`, {
        cx: `97`,
        cy: `39`,
        r: `.85`,
        opacity: `0.15`
      }), jsxRuntime.jsx(`circle`, {
        cx: `97`,
        cy: `51`,
        r: `.85`,
        opacity: `0.19`
      }), jsxRuntime.jsx(`circle`, {
        cx: `97`,
        cy: `63`,
        r: `.85`,
        opacity: `0.20`
      }), jsxRuntime.jsx(`circle`, {
        cx: `97`,
        cy: `75`,
        r: `.85`,
        opacity: `0.19`
      }), jsxRuntime.jsx(`circle`, {
        cx: `97`,
        cy: `87`,
        r: `.85`,
        opacity: `0.15`
      }), jsxRuntime.jsx(`circle`, {
        cx: `97`,
        cy: `99`,
        r: `.85`,
        opacity: `0.09`
      }), jsxRuntime.jsx(`circle`, {
        cx: `110`,
        cy: `15`,
        r: `.85`,
        opacity: `0.03`
      }), jsxRuntime.jsx(`circle`, {
        cx: `110`,
        cy: `27`,
        r: `.85`,
        opacity: `0.11`
      }), jsxRuntime.jsx(`circle`, {
        cx: `110`,
        cy: `39`,
        r: `.85`,
        opacity: `0.17`
      }), jsxRuntime.jsx(`circle`, {
        cx: `110`,
        cy: `51`,
        r: `.85`,
        opacity: `0.21`
      }), jsxRuntime.jsx(`circle`, {
        cx: `110`,
        cy: `63`,
        r: `.85`,
        opacity: `0.22`
      }), jsxRuntime.jsx(`circle`, {
        cx: `110`,
        cy: `75`,
        r: `.85`,
        opacity: `0.21`
      }), jsxRuntime.jsx(`circle`, {
        cx: `110`,
        cy: `87`,
        r: `.85`,
        opacity: `0.17`
      }), jsxRuntime.jsx(`circle`, {
        cx: `110`,
        cy: `99`,
        r: `.85`,
        opacity: `0.11`
      }), jsxRuntime.jsx(`circle`, {
        cx: `110`,
        cy: `111`,
        r: `.85`,
        opacity: `0.03`
      }), jsxRuntime.jsx(`circle`, {
        cx: `123`,
        cy: `15`,
        r: `.85`,
        opacity: `0.04`
      }), jsxRuntime.jsx(`circle`, {
        cx: `123`,
        cy: `27`,
        r: `.85`,
        opacity: `0.13`
      }), jsxRuntime.jsx(`circle`, {
        cx: `123`,
        cy: `39`,
        r: `.85`,
        opacity: `0.19`
      }), jsxRuntime.jsx(`circle`, {
        cx: `123`,
        cy: `51`,
        r: `.85`,
        opacity: `0.22`
      }), jsxRuntime.jsx(`circle`, {
        cx: `123`,
        cy: `63`,
        r: `.85`,
        opacity: `0.24`
      }), jsxRuntime.jsx(`circle`, {
        cx: `123`,
        cy: `75`,
        r: `.85`,
        opacity: `0.22`
      }), jsxRuntime.jsx(`circle`, {
        cx: `123`,
        cy: `87`,
        r: `.85`,
        opacity: `0.19`
      }), jsxRuntime.jsx(`circle`, {
        cx: `123`,
        cy: `99`,
        r: `.85`,
        opacity: `0.13`
      }), jsxRuntime.jsx(`circle`, {
        cx: `123`,
        cy: `111`,
        r: `.85`,
        opacity: `0.04`
      }), jsxRuntime.jsx(`circle`, {
        cx: `201`,
        cy: `15`,
        r: `.85`,
        opacity: `0.04`
      }), jsxRuntime.jsx(`circle`, {
        cx: `201`,
        cy: `27`,
        r: `.85`,
        opacity: `0.13`
      }), jsxRuntime.jsx(`circle`, {
        cx: `201`,
        cy: `39`,
        r: `.85`,
        opacity: `0.19`
      }), jsxRuntime.jsx(`circle`, {
        cx: `201`,
        cy: `51`,
        r: `.85`,
        opacity: `0.22`
      }), jsxRuntime.jsx(`circle`, {
        cx: `201`,
        cy: `63`,
        r: `.85`,
        opacity: `0.24`
      }), jsxRuntime.jsx(`circle`, {
        cx: `201`,
        cy: `75`,
        r: `.85`,
        opacity: `0.22`
      }), jsxRuntime.jsx(`circle`, {
        cx: `201`,
        cy: `87`,
        r: `.85`,
        opacity: `0.19`
      }), jsxRuntime.jsx(`circle`, {
        cx: `201`,
        cy: `99`,
        r: `.85`,
        opacity: `0.13`
      }), jsxRuntime.jsx(`circle`, {
        cx: `201`,
        cy: `111`,
        r: `.85`,
        opacity: `0.04`
      }), jsxRuntime.jsx(`circle`, {
        cx: `214`,
        cy: `15`,
        r: `.85`,
        opacity: `0.03`
      }), jsxRuntime.jsx(`circle`, {
        cx: `214`,
        cy: `27`,
        r: `.85`,
        opacity: `0.11`
      }), jsxRuntime.jsx(`circle`, {
        cx: `214`,
        cy: `39`,
        r: `.85`,
        opacity: `0.17`
      }), jsxRuntime.jsx(`circle`, {
        cx: `214`,
        cy: `51`,
        r: `.85`,
        opacity: `0.21`
      }), jsxRuntime.jsx(`circle`, {
        cx: `214`,
        cy: `63`,
        r: `.85`,
        opacity: `0.22`
      }), jsxRuntime.jsx(`circle`, {
        cx: `214`,
        cy: `75`,
        r: `.85`,
        opacity: `0.21`
      }), jsxRuntime.jsx(`circle`, {
        cx: `214`,
        cy: `87`,
        r: `.85`,
        opacity: `0.17`
      }), jsxRuntime.jsx(`circle`, {
        cx: `214`,
        cy: `99`,
        r: `.85`,
        opacity: `0.11`
      }), jsxRuntime.jsx(`circle`, {
        cx: `214`,
        cy: `111`,
        r: `.85`,
        opacity: `0.03`
      }), jsxRuntime.jsx(`circle`, {
        cx: `227`,
        cy: `27`,
        r: `.85`,
        opacity: `0.09`
      }), jsxRuntime.jsx(`circle`, {
        cx: `227`,
        cy: `39`,
        r: `.85`,
        opacity: `0.15`
      }), jsxRuntime.jsx(`circle`, {
        cx: `227`,
        cy: `51`,
        r: `.85`,
        opacity: `0.19`
      }), jsxRuntime.jsx(`circle`, {
        cx: `227`,
        cy: `63`,
        r: `.85`,
        opacity: `0.20`
      }), jsxRuntime.jsx(`circle`, {
        cx: `227`,
        cy: `75`,
        r: `.85`,
        opacity: `0.19`
      }), jsxRuntime.jsx(`circle`, {
        cx: `227`,
        cy: `87`,
        r: `.85`,
        opacity: `0.15`
      }), jsxRuntime.jsx(`circle`, {
        cx: `227`,
        cy: `99`,
        r: `.85`,
        opacity: `0.09`
      }), jsxRuntime.jsx(`circle`, {
        cx: `240`,
        cy: `27`,
        r: `.85`,
        opacity: `0.07`
      }), jsxRuntime.jsx(`circle`, {
        cx: `240`,
        cy: `39`,
        r: `.85`,
        opacity: `0.13`
      }), jsxRuntime.jsx(`circle`, {
        cx: `240`,
        cy: `51`,
        r: `.85`,
        opacity: `0.16`
      }), jsxRuntime.jsx(`circle`, {
        cx: `240`,
        cy: `63`,
        r: `.85`,
        opacity: `0.18`
      }), jsxRuntime.jsx(`circle`, {
        cx: `240`,
        cy: `75`,
        r: `.85`,
        opacity: `0.16`
      }), jsxRuntime.jsx(`circle`, {
        cx: `240`,
        cy: `87`,
        r: `.85`,
        opacity: `0.13`
      }), jsxRuntime.jsx(`circle`, {
        cx: `240`,
        cy: `99`,
        r: `.85`,
        opacity: `0.07`
      }), jsxRuntime.jsx(`circle`, {
        cx: `253`,
        cy: `27`,
        r: `.85`,
        opacity: `0.04`
      }), jsxRuntime.jsx(`circle`, {
        cx: `253`,
        cy: `39`,
        r: `.85`,
        opacity: `0.10`
      }), jsxRuntime.jsx(`circle`, {
        cx: `253`,
        cy: `51`,
        r: `.85`,
        opacity: `0.14`
      }), jsxRuntime.jsx(`circle`, {
        cx: `253`,
        cy: `63`,
        r: `.85`,
        opacity: `0.15`
      }), jsxRuntime.jsx(`circle`, {
        cx: `253`,
        cy: `75`,
        r: `.85`,
        opacity: `0.14`
      }), jsxRuntime.jsx(`circle`, {
        cx: `253`,
        cy: `87`,
        r: `.85`,
        opacity: `0.10`
      }), jsxRuntime.jsx(`circle`, {
        cx: `253`,
        cy: `99`,
        r: `.85`,
        opacity: `0.04`
      }), jsxRuntime.jsx(`circle`, {
        cx: `266`,
        cy: `39`,
        r: `.85`,
        opacity: `0.07`
      }), jsxRuntime.jsx(`circle`, {
        cx: `266`,
        cy: `51`,
        r: `.85`,
        opacity: `0.10`
      }), jsxRuntime.jsx(`circle`, {
        cx: `266`,
        cy: `63`,
        r: `.85`,
        opacity: `0.12`
      }), jsxRuntime.jsx(`circle`, {
        cx: `266`,
        cy: `75`,
        r: `.85`,
        opacity: `0.10`
      }), jsxRuntime.jsx(`circle`, {
        cx: `266`,
        cy: `87`,
        r: `.85`,
        opacity: `0.07`
      }), jsxRuntime.jsx(`circle`, {
        cx: `279`,
        cy: `39`,
        r: `.85`,
        opacity: `0.03`
      }), jsxRuntime.jsx(`circle`, {
        cx: `279`,
        cy: `51`,
        r: `.85`,
        opacity: `0.07`
      }), jsxRuntime.jsx(`circle`, {
        cx: `279`,
        cy: `63`,
        r: `.85`,
        opacity: `0.08`
      }), jsxRuntime.jsx(`circle`, {
        cx: `279`,
        cy: `75`,
        r: `.85`,
        opacity: `0.07`
      }), jsxRuntime.jsx(`circle`, {
        cx: `279`,
        cy: `87`,
        r: `.85`,
        opacity: `0.03`
      }), jsxRuntime.jsx(`circle`, {
        cx: `292`,
        cy: `51`,
        r: `.85`,
        opacity: `0.02`
      }), jsxRuntime.jsx(`circle`, {
        cx: `292`,
        cy: `63`,
        r: `.85`,
        opacity: `0.04`
      }), jsxRuntime.jsx(`circle`, {
        cx: `292`,
        cy: `75`,
        r: `.85`,
        opacity: `0.02`
      })]
    }), jsxRuntime.jsxs(`g`, {
      stroke: `var(--blue)`,
      strokeLinecap: `round`,
      strokeWidth: `1.35`,
      opacity: `.52`,
      children: [jsxRuntime.jsx(`path`, {
        d: `M74 78h7m-3.5-3.5v7M244 70h7m-3.5-3.5v7M211 103h5m-2.5-2.5v5`
      }), jsxRuntime.jsx(`circle`, {
        cx: `87`,
        cy: `43`,
        r: `2.2`
      }), jsxRuntime.jsx(`circle`, {
        cx: `229`,
        cy: `87`,
        r: `1.6`
      })]
    }), jsxRuntime.jsxs(`g`, {
      transform: `rotate(-13 134 63)`,
      children: [jsxRuntime.jsx(`rect`, {
        x: `104`,
        y: `28`,
        width: `61`,
        height: `71`,
        rx: `11`,
        fill: `url(#wc-sheet)`,
        stroke: `var(--accent-line)`,
        strokeWidth: `1.4`
      }), jsxRuntime.jsx(`path`, {
        d: `M117 42h18m-18 7h32m-32 7h20m-20 7h25`,
        stroke: `var(--blue)`,
        opacity: `.28`,
        strokeWidth: `3`,
        strokeLinecap: `round`
      })]
    }), jsxRuntime.jsxs(`g`, {
      transform: `rotate(12 189 62)`,
      children: [jsxRuntime.jsx(`rect`, {
        x: `156`,
        y: `23`,
        width: `61`,
        height: `74`,
        rx: `11`,
        fill: `url(#wc-sheet)`,
        stroke: `var(--accent-line)`,
        strokeWidth: `1.4`
      }), jsxRuntime.jsx(`path`, {
        d: `M186 36h16m-22 8h22m-22 8h15m-15 8h21`,
        stroke: `var(--blue)`,
        opacity: `.28`,
        strokeWidth: `3`,
        strokeLinecap: `round`
      })]
    }), jsxRuntime.jsxs(`g`, {
      className: `welcome-terminal`,
      children: [jsxRuntime.jsx(`rect`, {
        x: `124`,
        y: `39`,
        width: `76`,
        height: `68`,
        rx: `16`,
        fill: `var(--blue)`
      }), jsxRuntime.jsx(`rect`, {
        x: `124`,
        y: `36`,
        width: `76`,
        height: `68`,
        rx: `16`,
        fill: `url(#wc-face)`
      }), jsxRuntime.jsx(`rect`, {
        x: `125`,
        y: `37`,
        width: `74`,
        height: `66`,
        rx: `15`,
        stroke: `white`,
        strokeOpacity: `.28`
      }), jsxRuntime.jsx(`path`, {
        d: `M143 57l13 13-13 13m20 0h17`,
        stroke: `var(--hero-symbol)`,
        strokeWidth: `5.2`,
        strokeLinecap: `round`,
        strokeLinejoin: `round`
      })]
    }), jsxRuntime.jsx(`path`, {
      d: `M218 13c1.8 9.5 3.3 11 12 13-8.7 2-10.2 3.5-12 13-1.8-9.5-3.3-11-12-13 8.7-2 10.2-3.5 12-13Z`,
      fill: `var(--hero-light)`,
      stroke: `var(--bg)`,
      strokeWidth: `2`,
      strokeLinejoin: `round`
    }), jsxRuntime.jsx(`path`, {
      d: `M102 94q.9 6 7 7-6.1 1-7 7-1-6-7-7 6-1 7-7Z`,
      fill: `var(--blue)`,
      opacity: `.75`
    })]
  });
}

// ── FunctionDeclaration · WithNameView
export function WithNameView({
  name: e,
  size: t = 17,
  className: n
}) {
  return jsxRuntime.jsx(`svg`, {
    className: n,
    width: t,
    height: t,
    viewBox: `0 0 24 24`,
    "aria-hidden": `true`,
    fill: `none`,
    stroke: `currentColor`,
    strokeLinejoin: `round`,
    strokeLinecap: `round`,
    strokeWidth: e === `more` ? 3.6 : 1.7,
    children: jsxRuntime.jsx(`path`, {
      d: ICON_PATHS[e]
    })
  });
}

// ── FunctionDeclaration · Component_11
export function Component_11() {
  return jsxRuntime.jsxs(`svg`, {
    width: 18,
    height: 18,
    "aria-hidden": `true`,
    viewBox: `0 0 24 24`,
    fill: `currentColor`,
    children: [jsxRuntime.jsx(`path`, {
      d: `M2 6a2.5 2.5 0 0 1 2.5-2.5h5l2.7 2.8h7.3A2.5 2.5 0 0 1 22 8.8V17H2Z`
    }), jsxRuntime.jsx(`path`, {
      fill: `var(--rail)`,
      d: `M2 9h20v9H2z`
    }), jsxRuntime.jsx(`path`, {
      opacity: `.78`,
      d: `M2 10h20v8a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 18Z`
    })]
  });
}

// ── VariableDeclaration · Icons_500_i4, Icons_500_a4, Icons_500_o4, Icons_500_s4
export var Icons_500_i4 = React.createContext(() => {}),
  Icons_500_a4 = React.createContext(!1),
  Icons_500_o4 = React.createContext(!1),
  Icons_500_s4 = React.createContext(null);

// ── VariableDeclaration · Icons_507_m4
export var Icons_507_m4 = React.createContext(``);

// ── FunctionDeclaration · WithText
export function WithText({
  text: e
}) {
  let t = React.useContext(Icons_507_m4);
  if (!t) return jsxRuntime.jsx(jsxRuntime.Fragment, {
    children: e
  });
  let n = e.split(RegExp(`(` + t.replace(/[.*+?^${}()|[\]\\]/g, `\\$&`) + `)`, `ig`));
  return jsxRuntime.jsx(jsxRuntime.Fragment, {
    children: n.map((e, t) => t % 2 ? jsxRuntime.jsx(`mark`, {
      children: e
    }, t) : e)
  });
}

// ── FunctionDeclaration · Icon_509Icon
export function Icon_509Icon(e, t) {
  let n = React.useRef(null);
  return React.useLayoutEffect(() => {
    let r = n.current;
    if (!r || !t) return;
    let i = `sessionDae.scroll.` + location.pathname + `.` + e,
      a = 0;
    try {
      a = Number(sessionStorage.getItem(i)) || 0;
    } catch {}
    r.scrollTop = e === `search` ? 0 : a;
    let o = () => {
      try {
        sessionStorage.setItem(i, String(r.scrollTop));
      } catch {}
    };
    return r.addEventListener(`scroll`, o), () => r.removeEventListener(`scroll`, o);
  }, [e, t]), n;
}

// ── FunctionDeclaration · WorkspacePicker
export function WorkspacePicker({
  project: e,
  change: t
}) {
  return jsxRuntime.jsx(`div`, {
    className: `sessionDae-workspace-picker`,
    children: jsxRuntime.jsx(`div`, {
      role: `group`,
      "aria-label": `会话分组`,
      onKeyDown: e => {
        if (e.key !== `ArrowRight` && e.key !== `ArrowLeft`) return;
        e.preventDefault();
        let n = e.key === `ArrowLeft`;
        e.currentTarget.querySelectorAll(`button`)[Number(!n)]?.focus(), t(n);
      },
      children: [!0, !1].map(n => jsxRuntime.jsxs(`button`, {
        type: `button`,
        title: n ? `按项目分组` : `按状态分组`,
        "aria-label": n ? `按项目分组` : `按状态分组`,
        "aria-pressed": e === n,
        onClick: () => t(n),
        children: [n ? jsxRuntime.jsx(WithNameView, {
          name: `folder`,
          size: 14
        }) : jsxRuntime.jsx(`svg`, {
          width: `14`,
          height: `14`,
          viewBox: `0 0 24 24`,
          stroke: `currentColor`,
          strokeWidth: `1.8`,
          fill: `none`,
          strokeLinecap: `round`,
          "aria-hidden": `true`,
          children: jsxRuntime.jsx(`path`, {
            d: `M3.5 6h.7M3.5 12h.7M3.5 18h.7M9 6h11M9 12h11M9 18h11`
          })
        }), n ? `项目` : `状态`]
      }, String(n)))
    })
  });
}

// ── ExpressionStatement · (无)
React.createContext(!1);

// ── FunctionDeclaration · Icon_532Icon
export function Icon_532Icon() {
  let [e, t] = React.useState(!1);
  return React.useEffect(() => {
    if (typeof window > `u` || typeof window.matchMedia != `function`) return;
    let e = window.matchMedia(Util_530_f3),
      n = window.matchMedia(Util_530_p3),
      r = () => t(function (e, t) {
        return e || t;
      }(e.matches, n.matches));
    return r(), e.addEventListener(`change`, r), n.addEventListener(`change`, r), () => {
      e.removeEventListener(`change`, r), n.removeEventListener(`change`, r);
    };
  }, []), e;
}

// ── FunctionDeclaration · GearRingIcon
export function GearRingIcon({
  size: e
}) {
  let t = [];
  for (let e = 0; e < 10; e++) {
    let n = e * 360 / 10 * Math.PI / 180,
      r = 9 * Math.PI / 180,
      i = 3.6 * Math.PI / 180,
      a = [[50 + 37 * Math.cos(n - r), 50 + 37 * Math.sin(n - r)], [50 + 47 * Math.cos(n - i), 50 + 47 * Math.sin(n - i)], [50 + 47 * Math.cos(n + i), 50 + 47 * Math.sin(n + i)], [50 + 37 * Math.cos(n + r), 50 + 37 * Math.sin(n + r)]];
    for (let [e, n] of a) t.push(`${e.toFixed(2)},${n.toFixed(2)}`);
  }
  return React.createElement(`svg`, {
    width: e,
    height: e,
    viewBox: `0 0 100 100`,
    className: `sessionDae-gear-ring`,
    style: {
      transition: `transform 0.2s ease`
    },
    "aria-hidden": `true`
  }, React.createElement(`polygon`, {
    points: t.join(` `),
    fill: `none`,
    stroke: DESIGN_TOKENS.ink_muted_48,
    strokeWidth: 5,
    strokeLinejoin: `round`
  }));
}

// ── FunctionDeclaration · Icon_542Icon
export function Icon_542Icon() {
  return React.createElement(`svg`, {
    width: 8.5,
    height: 8.5,
    viewBox: `0 0 24 24`,
    "aria-hidden": `true`
  }, React.createElement(`path`, {
    fill: `currentColor`,
    d: GearAvatarInitial_t6
  }));
}

// ── FunctionDeclaration · Icon_543Icon
export function Icon_543Icon() {
  return React.createElement(`svg`, {
    width: 16,
    height: 16,
    viewBox: `0 0 24 24`,
    "aria-hidden": `true`
  }, React.createElement(`path`, {
    fill: `currentColor`,
    d: `M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0 2c-3.33 0-8 1.67-8 5v1h16v-1c0-3.33-4.67-5-8-5Z`
  }));
}

// ── FunctionDeclaration · Icon
export function Icon({
  name: e,
  size: t = 16,
  className: n,
  style: r,
  title: i
}) {
  let a = ICON_REGISTRY[e];
  return jsxRuntime.jsxs(`svg`, {
    viewBox: ICON_VIEWBOX,
    width: t,
    height: t,
    fill: `none`,
    stroke: `currentColor`,
    strokeWidth: 1.5,
    strokeLinecap: `round`,
    strokeLinejoin: `round`,
    className: n,
    style: {
      flex: `none`,
      display: `block`,
      ...r
    },
    "aria-hidden": !i || void 0,
    role: i ? `img` : void 0,
    children: [i ? jsxRuntime.jsx(`title`, {
      children: i
    }) : null, a.paths.map((e, t) => jsxRuntime.jsx(`path`, {
      d: e.d,
      fill: e.fill ? `currentColor` : `none`,
      stroke: e.fill ? `none` : `currentColor`
    }, t))]
  });
}

// ── FunctionDeclaration · Icon_609Icon
function Icon_609Icon(e, t) {
  switch (e.kind) {
    case `text`:
      return e.text;
    case `code`:
      return React.createElement(`code`, {
        key: t,
        style: Util_612_hx.code
      }, e.text);
    case `math`:
      return React.createElement(`code`, {
        key: t,
        style: Util_612_hx.code
      }, e.display ? `$$${e.text}$$` : `$${e.text}$`);
    case `bold`:
      return React.createElement(`strong`, {
        key: t
      }, e.children.map((e, t) => Icon_609Icon(e, t)));
    case `italic`:
      return React.createElement(`em`, {
        key: t
      }, e.children.map((e, t) => Icon_609Icon(e, t)));
    case `link`:
      return e.href === null ? e.children.map((e, t) => Icon_609Icon(e, t)) : React.createElement(`a`, {
        key: t,
        href: e.href,
        target: `_blank`,
        rel: `noopener noreferrer`
      }, e.children.map((e, t) => Icon_609Icon(e, t)));
    case `br`:
      return React.createElement(`br`, {
        key: t
      });
  }
}

// ── FunctionDeclaration · Icon_610Icon
export function Icon_610Icon(e, t) {
  switch (e.kind) {
    case `paragraph`:
      return React.createElement(`p`, {
        key: t,
        style: Util_612_gx.paragraph
      }, e.children.map((e, t) => Icon_609Icon(e, t)));
    case `heading`:
      {
        let n = `h${e.depth}`;
        return React.createElement(n, {
          key: t,
          style: Util_612_gx.heading
        }, e.children.map((e, t) => Icon_609Icon(e, t)));
      }
    case `code_block`:
      return React.createElement(`pre`, {
        key: t,
        style: Util_612_gx.code_block
      }, e.text);
    case `list`:
      return e.ordered ? React.createElement(`ol`, {
        key: t,
        style: Util_612_gx.list
      }, e.items.map((e, t) => React.createElement(`li`, {
        key: t
      }, e.blocks.map((e, t) => Icon_610Icon(e, t))))) : React.createElement(`ul`, {
        key: t,
        style: Util_612_gx.list
      }, e.items.map((e, t) => React.createElement(`li`, {
        key: t
      }, e.blocks.map((e, t) => Icon_610Icon(e, t)))));
    case `blockquote`:
      return React.createElement(`blockquote`, {
        key: t,
        style: Util_612_gx.blockquote
      }, e.children.map((e, t) => Icon_610Icon(e, t)));
    case `hr`:
      return React.createElement(`hr`, {
        key: t,
        style: Util_612_gx.hr
      });
    case `table`:
      return React.createElement(`table`, {
        key: t,
        style: Util_612_gx.table
      }, React.createElement(`thead`, null, React.createElement(`tr`, null, e.header.map((e, t) => React.createElement(`th`, {
        key: t,
        style: Util_612_gx.th
      }, e.map((e, t) => Icon_609Icon(e, t)))))), React.createElement(`tbody`, null, e.rows.map((e, t) => React.createElement(`tr`, {
        key: t
      }, e.map((e, t) => React.createElement(`td`, {
        key: t,
        style: Util_612_gx.td
      }, e.map((e, t) => Icon_609Icon(e, t))))))));
  }
}

// ── FunctionDeclaration · WithCheckedView
export function WithCheckedView({
  checked: e
}) {
  return jsxRuntime.jsx(`span`, {
    style: {
      ...OverlayRgb2.checkbox,
      ...(e ? OverlayRgb2.checkbox_checked : {})
    },
    children: e && jsxRuntime.jsx(Icon, {
      name: `check`,
      size: 11
    })
  });
}

// ── FunctionDeclaration · Icon_662Icon
function Icon_662Icon(e) {
  let [t, n] = React.useState(null);
  return React.useEffect(() => {
    let t = e.current;
    if (t == null || typeof ResizeObserver > `u`) return;
    let r = () => n(t.clientWidth);
    r();
    let i = new ResizeObserver(r);
    return i.observe(t), () => i.disconnect();
  }, [e]), t;
}

// ── FunctionDeclaration · CompanionGoldRgbView
export function CompanionGoldRgbView({
  name: e,
  pose: t = `idle`,
  size: n,
  label: r = `智能伙伴`,
  style: i,
  greeting: a
}) {
  let o = React.useRef(null),
    s = Icon_662Icon(o),
    c = n ?? Math.max(0, Math.min(343, s ?? 343)),
    l = Helper_660_w7(c),
    d = a == null ? {
      fixed: !1,
      text: ``
    } : {
      fixed: !0,
      text: a
    },
    f = function (e) {
      let t = (e ?? ``).trim();
      return t === `` ? {
        named: !1,
        lead: `你好，给我起个名字吧！`,
        name: ``
      } : {
        named: !0,
        lead: `嗨，我是`,
        name: t
      };
    }(e),
    [m, h] = React.useState(0),
    [g, _] = React.useState(!1),
    v = () => {
      h(e => e + 1), _(!0), window.setTimeout(() => _(!1), 520);
    },
    y = Assistant_659_x7.raisedArm,
    b = t === `wave`,
    x = l.figure.width * 1.3;
  return jsxRuntime.jsxs(`div`, {
    ref: o,
    className: `sessionDae-cp-root`,
    style: {
      ...i,
      width: c,
      height: l.height
    },
    children: [jsxRuntime.jsx(`style`, {
      children: CompanionGoldRgb
    }), jsxRuntime.jsx(`div`, {
      className: `sessionDae-cp-glow`,
      style: {
        left: l.figure.left + l.figure.width / 2 - x / 2,
        top: l.figure.top + l.figure.height / 2 - x / 2,
        width: x,
        height: x,
        background: `radial-gradient(ellipse closest-side at center, rgba(var(--sessionDae-companion-gold-rgb), 0.24) 0%, rgba(var(--sessionDae-companion-gold-rgb), 0.14) 40%, rgba(var(--sessionDae-companion-gold-rgb), 0.06) 65%, transparent 80%)`
      }
    }), l.stars.map((e, t) => jsxRuntime.jsx(`svg`, {
      className: `sessionDae-cp-star`,
      style: {
        left: e.left - e.size / 2,
        top: e.top - e.size / 2,
        width: e.size,
        height: e.size,
        animationDuration: `${e.period_s}s`,
        animationDelay: `${-e.delay_s}s`
      },
      viewBox: `0 0 24 24`,
      "aria-hidden": `true`,
      children: jsxRuntime.jsx(`path`, {
        d: `M12 0 C12.6 6.8 17.2 11.4 24 12 C17.2 12.6 12.6 17.2 12 24 C11.4 17.2 6.8 12.6 0 12 C6.8 11.4 11.4 6.8 12 0 Z`,
        fill: `var(--sessionDae-companion-gold)`
      })
    }, t)), jsxRuntime.jsx(`div`, {
      className: `sessionDae-cp-shadow`,
      style: {
        left: l.shadow.left,
        top: l.shadow.top,
        width: l.shadow.width,
        height: l.shadow.height,
        borderRadius: `50%`,
        background: `radial-gradient(ellipse at center, rgba(var(--sessionDae-overlay-rgb), 0.26) 0%, rgba(var(--sessionDae-overlay-rgb), 0.12) 55%, transparent 75%)`
      }
    }), jsxRuntime.jsx(`div`, {
      className: `sessionDae-cp-jump${g ? ` is-jumping` : ``}`,
      style: {
        left: l.figure.left,
        top: l.figure.top,
        width: l.figure.width,
        height: l.figure.height
      },
      children: jsxRuntime.jsx(`div`, {
        className: `sessionDae-cp-hover`,
        role: `img`,
        "aria-label": r,
        title: r,
        onClick: v,
        children: jsxRuntime.jsx(`div`, {
          className: `sessionDae-cp-breathe`,
          children: jsxRuntime.jsxs(`div`, {
            className: `sessionDae-cp-stage`,
            style: {
              width: l.stage.side,
              height: l.stage.side,
              marginLeft: -l.stage.side / 2,
              transform: `scale(1, ${l.stage.scaleY})`
            },
            children: [jsxRuntime.jsx(`img`, {
              className: `sessionDae-cp-body`,
              src: Assistant_659_v7,
              alt: ``,
              draggable: !1,
              style: {
                zIndex: b ? 1 : 2
              }
            }), jsxRuntime.jsx(`img`, {
              className: `sessionDae-cp-body`,
              src: Assistant_659_y7,
              alt: ``,
              draggable: !1,
              style: {
                zIndex: b ? 2 : 1
              }
            }), b ? jsxRuntime.jsx(`img`, {
              className: `sessionDae-cp-arm`,
              src: Assistant_659_b7,
              alt: ``,
              draggable: !1,
              style: {
                left: `${y.left}%`,
                top: `${y.top}%`,
                width: `${y.width}%`,
                transform: `rotate(${y.rotate}deg)`,
                transformOrigin: y.origin,
                zIndex: 3
              }
            }) : null]
          })
        })
      })
    }, m), jsxRuntime.jsxs(`div`, {
      className: `sessionDae-cp-bubble`,
      style: {
        top: l.bubble.top,
        maxWidth: l.bubble.maxWidth,
        minHeight: l.bubble.minHeight,
        padding: `${l.bubble.padY}px ${l.bubble.padX}px`,
        borderRadius: l.bubble.radius,
        fontSize: l.bubble.fontSize,
        fontWeight: 600,
        lineHeight: 1.35,
        whiteSpace: `normal`
      },
      children: [jsxRuntime.jsx(`span`, {
        className: `sessionDae-cp-bubble-text`,
        children: d.fixed ? d.text : f.named ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
          children: [f.lead, ` `, jsxRuntime.jsx(`b`, {
            children: f.name
          })]
        }) : f.lead
      }, d.fixed ? d.text : f.name), jsxRuntime.jsx(`svg`, {
        className: `sessionDae-cp-tail`,
        style: {
          left: `calc(${l.bubble.tailAt * 100}% - ${l.k * 8}px)`,
          top: `100%`,
          width: 22 * l.k,
          height: 22 * l.k,
          overflow: `visible`
        },
        viewBox: `0 0 22 22`,
        "aria-hidden": `true`,
        children: jsxRuntime.jsx(`path`, {
          d: `M2 0 L20 0 C18 6 14 14 7 21 C7 13 4 6 2 0 Z`,
          fill: `var(--sessionDae-companion-bubble)`
        })
      })]
    })]
  });
}

// ── FunctionDeclaration · OverlayRgbView
export function OverlayRgbView({
  options: e,
  value: t,
  on_pick: n,
  disabled: r
}) {
  return jsxRuntime.jsx(`div`, {
    role: `radiogroup`,
    "aria-label": `推理强度`,
    style: {
      display: `flex`,
      gap: 4,
      padding: 4,
      borderRadius: 12,
      background: DESIGN_TOKENS.surface_chip,
      border: `1px solid ${DESIGN_TOKENS.hairline}`
    },
    children: e.map(e => {
      let i = e === t;
      return jsxRuntime.jsx(`button`, {
        type: `button`,
        role: `radio`,
        "aria-checked": i,
        disabled: r,
        onClick: () => n(e),
        style: {
          flex: 1,
          padding: `8px 10px`,
          borderRadius: 9,
          border: `1px solid transparent`,
          background: i ? DESIGN_TOKENS.canvas : `transparent`,
          color: i ? DESIGN_TOKENS.ink : DESIGN_TOKENS.ink_muted_48,
          fontWeight: i ? 650 : 500,
          fontSize: 13.5,
          cursor: `pointer`,
          boxShadow: i ? `0 1px 3px rgba(var(--sessionDae-overlay-rgb), 0.12)` : void 0
        },
        children: e
      }, e);
    })
  });
}

// ── FunctionDeclaration · WithShownView
export function WithShownView({
  shown: e = !1,
  dot: t = !1
} = {}) {
  let n = e ? OverlayRgb_nS : OverlayRgb_tS;
  return jsxRuntime.jsxs(`svg`, {
    width: 20,
    height: 20,
    viewBox: `0 0 20 20`,
    "aria-hidden": `true`,
    focusable: `false`,
    style: {
      overflow: `visible`,
      display: `block`
    },
    children: [jsxRuntime.jsx(`path`, {
      d: OverlayRgb_T9,
      fill: e ? OverlayRgb_nS : `none`,
      stroke: n,
      strokeWidth: 1.8,
      strokeLinejoin: `round`
    }), jsxRuntime.jsx(`path`, {
      d: OverlayRgb_E9,
      fill: `none`,
      stroke: n,
      strokeWidth: 1.6,
      strokeLinecap: `round`,
      strokeLinejoin: `round`
    }), OverlayRgb_eS.map(t => jsxRuntime.jsx(`rect`, {
      x: t.x,
      y: t.y,
      width: t.w,
      height: t.h,
      rx: t.rx,
      fill: e ? OverlayRgb_iS : n
    }, t.x)), t ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
      children: [jsxRuntime.jsx(`circle`, {
        cx: 16,
        cy: 4,
        r: 4.25,
        fill: OverlayRgb_aS
      }), jsxRuntime.jsx(`circle`, {
        cx: 16,
        cy: 4,
        r: 2.75,
        fill: OverlayRgb_rS
      })]
    }) : null]
  });
}

// ── FunctionDeclaration · ListSection
export function ListSection({
  label: e,
  count: t,
  count_override: n,
  collapsed: r,
  on_toggle: i,
  accent: a,
  children: o,
  header_extra: s,
  max_body_height: c
}) {
  let l = React.useRef(null);
  return React.useLayoutEffect(() => {
    let n = l.current;
    if (!n || r || e === `Agents` || t <= Util_688_S) return;
    let i = Array.from(n.children).slice(0, Util_688_S);
    if (i.length < Util_688_S) return;
    let a = () => {
      let e = i[5].getBoundingClientRect().bottom - i[0].getBoundingClientRect().top,
        t = getComputedStyle(n),
        r = parseFloat(t.paddingTop) + parseFloat(t.paddingBottom);
      e > 0 && n.style.setProperty(`--session-rows`, Math.ceil(e + r) + `px`);
    };
    a();
    let o = new ResizeObserver(a);
    return i.forEach(e => o.observe(e)), () => {
      o.disconnect(), n.style.removeProperty(`--session-rows`);
    };
  }, [r, t, e, o]), jsxRuntime.jsxs(`div`, {
    className: `sessionDae-list-section`,
    "data-section": e,
    "data-empty": !t,
    style: PurpleRgb_J.section,
    children: [jsxRuntime.jsxs(`div`, {
      style: PurpleRgb_J.section_header,
      className: `sessionDae-section-header`,
      "aria-expanded": !r,
      onClick: i,
      role: `button`,
      tabIndex: 0,
      onKeyDown: e => {
        e.target === e.currentTarget && (e.key === `Enter` || e.key === ` ` || r && e.key === `ArrowRight` || !r && e.key === `ArrowLeft`) && (e.preventDefault(), i());
      },
      children: [jsxRuntime.jsxs(`span`, {
        style: PurpleRgb_J.section_left,
        children: [e === `Active` ? jsxRuntime.jsx(`svg`, {
          "aria-hidden": `true`,
          viewBox: `0 0 24 24`,
          width: `15`,
          height: `15`,
          fill: `none`,
          stroke: `currentColor`,
          strokeWidth: `1.8`,
          strokeLinejoin: `round`,
          strokeLinecap: `round`,
          children: jsxRuntime.jsx(`path`, {
            d: `M2 12h5l3.5-9 4 18 3-9H22`
          })
        }) : e === `History` || e === `归档` ? jsxRuntime.jsx(WithNameView, {
          name: `history`,
          size: 15
        }) : jsxRuntime.jsx(Icon, {
          name: `sparkle`,
          size: 15,
          style: {
            color: a
          }
        }), jsxRuntime.jsx(`span`, {
          children: e === `Active` ? `进行中` : e === `History` ? `历史会话` : e
        })]
      }), jsxRuntime.jsxs(`span`, {
        style: {
          display: `flex`,
          alignItems: `center`,
          gap: 4
        },
        children: [s, jsxRuntime.jsx(`span`, {
          title: e === `Agents` ? void 0 : e === `归档` ? `共 ${t} 个归档项目` : `共 ${t} 条会话${t > Util_688_S ? `，展开后可滚动查看` : ``}`,
          style: PurpleRgb_J.section_badge,
          children: n ?? t
        }), jsxRuntime.jsx(WithNameView, {
          name: `right`,
          size: 14,
          className: `sessionDae-fold-chevron`
        })]
      })]
    }), jsxRuntime.jsx(`div`, {
      ref: l,
      className: `sessionDae-section-body`,
      style: {
        ...PurpleRgb_J.section_body,
        ...(r ? PurpleRgb_J.section_body_collapsed : {}),
        ...(!r && c ? {
          maxHeight: e === `Agents` ? c : `var(--session-rows, none)`,
          overflowY: `auto`
        } : {})
      },
      children: !r && o
    })]
  });
}

// ── VariableDeclaration · SourceLine
export var SourceLine = React.memo(function ({
  source: e
}) {
  let t = e.split(`
`);
  return t.length > 6e3 ? jsxRuntime.jsx(`span`, {
    className: `sessionDae-long-code`,
    children: e
  }) : jsxRuntime.jsx(`span`, {
    className: `sessionDae-source`,
    children: t.map((e, n) => jsxRuntime.jsxs(`span`, {
      className: `sessionDae-source-line`,
      children: [TokView(e), n + 1 < t.length ? `
` : null]
    }, n))
  });
});

// ── FunctionDeclaration · WithChildrenView
export function WithChildrenView({
  children: e
}) {
  let [t, n] = React.useState(null),
    r = React.useMemo(() => {
      let e = new Map();
      return {
        open: n,
        mount(t) {
          return e.set(t, (e.get(t) ?? 0) + 1), () => {
            let r = (e.get(t) ?? 1) - 1;
            r ? e.set(t, r) : e.delete(t), queueMicrotask(() => {
              e.has(t) || n(e => e?.origin === t ? null : e);
            });
          };
        }
      };
    }, []);
  return jsxRuntime.jsxs(FilePreview_yw.Provider, {
    value: r,
    children: [e, t && jsxRuntime.jsx(FilePreview2, {
      selection: t,
      dismiss: () => n(null)
    })]
  });
}

// ── VariableDeclaration · Icon_739Icon
export function Icon_739Icon(e) {
  return e.split(`\\`).join(`/`).normalize(`NFC`);
}

// ── VariableDeclaration · Icons_739_xw, Icons_739_Sw, Icons_739_Cw
export var Icons_739_xw = React.createContext(``),
  Icons_739_Sw = Icons_739_xw.Provider,
  Icons_739_Cw = React.createContext(null);

// ── FunctionDeclaration · Icon_740Icon
export function Icon_740Icon(e) {
  let t = React.useContext(Icons_739_Cw),
    n = React.useContext(Icons_739_xw),
    r = e && t?.files.get(Icon_739Icon(e)),
    i = r && (t.available.get(r.id) ?? 1 / 0) <= (t.positions.get(n) ?? -1) ? r : void 0;
  return {
    local: t?.local ?? Helper_80_cn(),
    preview: i ? () => t.open(i) : void 0,
    problem: t?.problem?.replyKey ? void 0 : t?.problem
  };
}

// ── FunctionDeclaration · Icon_741Icon
export function Icon_741Icon(e, t) {
  let n = React.useContext(Icons_739_Cw)?.rows.get(e);
  if (!n) return t;
  let r = new Map(t);
  for (let e of n) {
    let t = r.get(e.name);
    r.set(e.name, t === void 0 || t === e.path ? e.path : null);
  }
  return r;
}

// ── FunctionDeclaration · FileDownloadView
export function FileDownloadView({
  file: e,
  bytes: t
}) {
  let [n, r] = React.useState(null),
    [i, a] = React.useState(``),
    o = React.useRef(null);
  return React.useEffect(() => () => o.current?.abort(), []), jsxRuntime.jsxs(`div`, {
    className: `output-save`,
    children: [jsxRuntime.jsx(`button`, {
      type: `button`,
      onClick: async function () {
        if (o.current) {
          o.current.abort();
          return;
        }
        let n = new AbortController();
        o.current = n;
        let i = {
          signal: n.signal,
          onProgress: t => r(Math.floor(t * 100 / Math.max(e.size, 1)))
        };
        a(``), r(0);
        try {
          let r = window.showSaveFilePicker;
          if (e.size > 20971520 && !r) throw Error(`文件较大，请使用支持文件保存的浏览器下载`);
          if (e.size > 20971520 && r) {
            let t = await r.call(window, {
              suggestedName: e.name
            });
            n.signal.throwIfAborted();
            let a = await t.createWritable();
            try {
              await Helper_732_fw(e, e => a.write(e), i), await a.close();
            } catch (e) {
              throw await a.abort().catch(() => {}), e;
            }
          } else {
            let r = [];
            t ? r.push(t) : await Helper_732_fw(e, async e => {
              r.push(new Blob([e]));
            }, i), n.signal.throwIfAborted();
            let a = URL.createObjectURL(new Blob(r, {
                type: e.mime
              })),
              o = document.createElement(`a`);
            o.download = e.name, o.href = a, document.body.appendChild(o), o.click(), o.remove(), window.setTimeout(() => URL.revokeObjectURL(a), 6e4);
          }
        } catch (e) {
          let t = e.name;
          !n.signal.aborted && t !== `AbortError` && t !== `NotAllowedError` && a(e.message || `下载失败，请重试`);
        } finally {
          o.current === n && (o.current = null, r(null));
        }
      },
      "aria-label": (n === null ? `下载 ` : `取消下载 `) + e.name,
      children: n === null ? jsxRuntime.jsxs(jsxRuntime.Fragment, {
        children: [jsxRuntime.jsx(`svg`, {
          width: `16`,
          height: `16`,
          viewBox: `0 0 16 16`,
          fill: `none`,
          stroke: `currentColor`,
          strokeWidth: `1.5`,
          strokeLinecap: `round`,
          strokeLinejoin: `round`,
          "aria-hidden": `true`,
          children: jsxRuntime.jsx(`path`, {
            d: `M8 2v8m-3-3 3 3 3-3M2 10v3h12v-3`
          })
        }), `下载`]
      }) : `取消 ` + n + `%`
    }), i && jsxRuntime.jsx(`small`, {
      role: `alert`,
      children: i
    })]
  });
}

// ── FunctionDeclaration · WithTaskView
export function WithTaskView({
  task: e,
  expanded: t,
  on_toggle: n
}) {
  let r = OverlayRgb_hk[e.status] || DESIGN_TOKENS.ink_muted_48;
  return jsxRuntime.jsxs(`div`, {
    style: OverlayRgb3.task,
    className: `sessionDae-card`,
    onClick: n,
    children: [jsxRuntime.jsxs(`div`, {
      style: OverlayRgb3.task_header,
      children: [jsxRuntime.jsx(`span`, {
        style: {
          ...OverlayRgb3.status_dot,
          background: r,
          boxShadow: `0 0 4px ${Helper_368_ug(r, .5)}`
        }
      }), jsxRuntime.jsx(`span`, {
        style: OverlayRgb3.task_title,
        children: e.title
      }), jsxRuntime.jsx(`span`, {
        style: {
          ...OverlayRgb3.status_pill,
          color: r,
          background: Helper_368_ug(r, .082),
          borderColor: Helper_368_ug(r, .25)
        },
        children: e.status
      }), e.assigned_to && jsxRuntime.jsxs(`span`, {
        style: OverlayRgb3.assignee,
        title: `assigned to`,
        children: [`@`, e.assigned_to]
      }), e.dependencies.length > 0 && jsxRuntime.jsxs(`span`, {
        style: OverlayRgb3.dep_badge,
        title: `dependencies`,
        children: [`→`, e.dependencies.length]
      })]
    }), t && jsxRuntime.jsxs(`div`, {
      style: OverlayRgb3.task_body,
      children: [e.description && jsxRuntime.jsx(`div`, {
        style: OverlayRgb3.task_desc,
        children: e.description
      }), e.result_summary && jsxRuntime.jsxs(`div`, {
        style: OverlayRgb3.summary,
        children: [jsxRuntime.jsx(`span`, {
          style: OverlayRgb3.section_label,
          children: `Result:`
        }), ` `, e.result_summary]
      }), e.artifact_paths.length > 0 && jsxRuntime.jsxs(`div`, {
        style: OverlayRgb3.artifacts,
        children: [jsxRuntime.jsx(`div`, {
          style: OverlayRgb3.section_label,
          children: `Artifacts:`
        }), e.artifact_paths.map(e => jsxRuntime.jsx(`div`, {
          style: OverlayRgb3.artifact_row,
          children: e
        }, e))]
      }), jsxRuntime.jsxs(`div`, {
        style: OverlayRgb3.meta,
        children: [jsxRuntime.jsxs(`span`, {
          children: [`created `, Helper_847_yk(e.created_at)]
        }), e.claimed_at && jsxRuntime.jsxs(`span`, {
          children: [`claimed `, Helper_847_yk(e.claimed_at)]
        }), e.completed_at && jsxRuntime.jsxs(`span`, {
          children: [`completed `, Helper_847_yk(e.completed_at)]
        })]
      })]
    })]
  });
}

// ── FunctionDeclaration · SideGripView
export function SideGripView() {
  let e = React.useRef(null),
    t = `sessionDae.side.width`;
  function n(n) {
    let r = e.current?.parentElement;
    if (r) {
      n > 0 ? r.style.setProperty(`--side-width`, Math.max(300, Math.min(900, n)) + `px`) : r.style.removeProperty(`--side-width`);
      try {
        localStorage.setItem(t, r.style.getPropertyValue(`--side-width`));
      } catch {}
    }
  }
  return React.useLayoutEffect(() => {
    try {
      n(parseInt(localStorage.getItem(t) || `0`));
    } catch {}
  }, []), jsxRuntime.jsx(`div`, {
    ref: e,
    role: `separator`,
    "aria-label": `调整btw宽度`,
    "aria-orientation": `vertical`,
    tabIndex: 0,
    className: `sessionDae-side-grip`,
    title: `拖动调整宽度，双击恢复默认`,
    onPointerDown: e => {
      e.preventDefault(), e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove: e => {
      e.currentTarget.hasPointerCapture(e.pointerId) && n(e.currentTarget.parentElement.getBoundingClientRect().right - e.clientX);
    },
    onDoubleClick: () => n(0),
    onKeyDown: e => {
      e.key === `Home` && n(0), (e.key === `ArrowLeft` || e.key === `ArrowRight`) && (e.preventDefault(), n(e.currentTarget.parentElement.offsetWidth + (e.key === `ArrowLeft` ? 20 : -20)));
    }
  });
}
