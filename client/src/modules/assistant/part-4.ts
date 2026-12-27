// sessionDae/client/src/modules/assistant/part-4.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：assistant — 智能伙伴（Standby）：代理面板、记忆、日程、审批、请求、通知、配对与桌面宠物。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { Helper_299_of, Helper_306_gf, Helper_332_xp, Helper_333_Sp, Helper_334_Cp, Standby_, useAssistantStore } from "./part-1.ts";
import { SessionDelete_2 } from "./part-2.ts";
import { Helper_1259_mY } from "./part-3.ts";
import { Helper_1246_TJ, Helper_1248_eY } from "../composer/part-7.ts";
import { Helper_303_pf } from "../dialogs/part-1.ts";
import { PetEyesView } from "../icons/part-3.ts";
import { Helper_307_f, Helper_308_vf, Helper_310_bf } from "../shared/part-1.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { Helper_1194_yK, Helper_1247_EJ, Helper_1250_rY, Helper_1251_iY, Helper_1252_oY, Helper_1253_sY, Helper_1254_cY, Helper_1255_lY, Helper_1256_uY, Helper_1257_dY, Helper_1264_bY, Util_1245_wJ, Util_1249_nY, Util_1249_tY, Util_1252_aY, Util_1263_vY, Util_1263_yY, Util_1268_wY } from "../shared/part-4.ts";
import { Helper_682_uS, useSessionStore } from "../store/part-1.ts";

// ── VariableDeclaration · Assistant_659_v7, Assistant_659_y7, Assistant_659_b7, Assistant_659_x7, Assistant_659_S7, Assistant_659_C7
export var Assistant_659_v7 = `/assets/buddy--n8iXted.png`,
  Assistant_659_y7 = `/assets/buddy-no-arms-BtDlW37Z.png`,
  Assistant_659_b7 = `/assets/arm-SU0q4_zA.png`,
  Assistant_659_x7 = Object.freeze({
    eyes: [{
      x: 36.2,
      y: 38.9,
      w: 7.4,
      h: 14.4
    }, {
      x: 56.3,
      y: 38.9,
      w: 7.4,
      h: 14.4
    }],
    raisedArm: {
      left: 68,
      top: 46,
      width: 12,
      rotate: 200,
      origin: `50% 0%`
    },
    eyelidTop: `#f7ad2d`,
    eyelidBottom: `#ea960f`,
    eyeInk: `#3e1202`
  }),
  Assistant_659_S7 = Object.freeze({
    blink: 150,
    hop: 700,
    jump: 950,
    settle: 380
  }),
  Assistant_659_C7 = Object.freeze({
    width: 343,
    height: 409,
    bubble: {
      top: 35,
      padX: 20,
      padY: 12,
      radius: 22,
      tailAt: .24,
      maxWidth: .86,
      fontSize: 17,
      minHeight: 46
    },
    figure: {
      top: 103,
      width: 250,
      height: 280
    },
    art: {
      width: 227 / 256,
      height: 229 / 256
    },
    shadow: {
      widthOfFigure: .7,
      height: 15,
      below: 2
    },
    stars: [{
      left: 20,
      top: 34,
      size: 19,
      delay_s: 0,
      period_s: 3.2
    }, {
      left: 80,
      top: 43,
      size: 16,
      delay_s: 1.1,
      period_s: 2.6
    }, {
      left: 6,
      top: 79,
      size: 14,
      delay_s: 2,
      period_s: 3.8
    }]
  });

// ── VariableDeclaration · PetAnimAttention
var PetAnimAttention = `
.sessionDae-pet-stage { position: relative; width: 100%; height: 100%; user-select: none; -webkit-user-select: none; touch-action: none; }
.sessionDae-pet-stage img { display: block; pointer-events: none; -webkit-user-drag: none; }
.sessionDae-pet-body, .sessionDae-pet-eyes { position: absolute; inset: 0; width: 100%; height: 100%; }
.sessionDae-pet-figure {
  position: absolute; inset: 0;
  transform-origin: 50% 96%;
  transition: transform 0.12s ease;
}
.sessionDae-pet-figure.is-dragging { transform: scale(1.04, 0.94); }
.sessionDae-pet-arm {
  position: absolute;
  transform-origin: ${Assistant_659_x7.raisedArm.origin};
}
.sessionDae-pet-shadow {
  position: absolute; left: 20%; right: 20%; bottom: 1%; height: 7%;
  border-radius: 50%;
  background: rgba(var(--sessionDae-overlay-rgb), 0.16);
  transform-origin: 50% 50%;
  transition: transform 0.15s ease, opacity 0.15s ease;
}
.sessionDae-pet-shadow.is-dragging { transform: scale(0.72); opacity: 0.55; }
@keyframes sessionDae-pet-breathe { 0%, 100% { transform: scale(1, 1); } 50% { transform: scale(0.992, 1.035); } }
@keyframes sessionDae-pet-breathe-quick { 0%, 100% { transform: scale(1, 1); } 50% { transform: scale(0.99, 1.05); } }
@keyframes sessionDae-pet-breathe-slow { 0%, 100% { transform: translateY(1.5%) scale(1, 1); } 50% { transform: translateY(1.5%) scale(1.008, 1.02); } }
@keyframes sessionDae-pet-sway { 0%, 100% { rotate: -1.6deg; } 50% { rotate: 1.8deg; } }
@keyframes sessionDae-pet-hop {
  0% { translate: 0 0; } 30% { translate: 0 -9%; } 58% { translate: 0 0; } 76% { translate: 0 -3%; } 100% { translate: 0 0; }
}
@keyframes sessionDae-pet-jump {
  0% { translate: 0 0; scale: 1 1; } 12% { translate: 0 2%; scale: 1.06 0.94; } 46% { translate: 0 -15%; scale: 0.97 1.04; }
  70% { translate: 0 0; scale: 1.05 0.95; } 86% { translate: 0 -5%; scale: 1 1; } 100% { translate: 0 0; scale: 1 1; }
}
@keyframes sessionDae-pet-settle { 0% { scale: 1.06 0.92; } 55% { scale: 0.98 1.04; } 100% { scale: 1 1; } }
@keyframes sessionDae-pet-wave { 0%, 100% { rotate: 0deg; } 50% { rotate: -16deg; } }
@keyframes sessionDae-pet-shadow-hop { 0%, 100% { scale: 1 1; opacity: 1; } 30% { scale: 0.8 0.8; opacity: 0.55; } }
@keyframes sessionDae-pet-shadow-jump { 0%, 100% { scale: 1 1; opacity: 1; } 12% { scale: 1.08 1.08; opacity: 1; } 46% { scale: 0.74 0.74; opacity: 0.5; } 70% { scale: 1.06 1.06; opacity: 1; } 86% { scale: 0.9 0.9; opacity: 0.8; } }
.sessionDae-pet-anim-idle .sessionDae-pet-figure { animation: sessionDae-pet-breathe 3.8s ease-in-out infinite; }
.sessionDae-pet-anim-thinking .sessionDae-pet-figure { animation: sessionDae-pet-breathe-quick 2.4s ease-in-out infinite, sessionDae-pet-sway 2.8s ease-in-out infinite; }
.sessionDae-pet-anim-attention .sessionDae-pet-figure { animation: sessionDae-pet-breathe 3.2s ease-in-out infinite; }
.sessionDae-pet-anim-success .sessionDae-pet-figure { animation: sessionDae-pet-breathe 3.8s ease-in-out infinite; }
.sessionDae-pet-anim-sleep .sessionDae-pet-figure { animation: sessionDae-pet-breathe-slow 6s ease-in-out infinite; }
.sessionDae-pet-pulse-hop .sessionDae-pet-figure { animation: sessionDae-pet-hop ${Assistant_659_S7.hop}ms ease-out 1; }
.sessionDae-pet-pulse-jump .sessionDae-pet-figure { animation: sessionDae-pet-jump ${Assistant_659_S7.jump}ms ease-in-out 1; }
.sessionDae-pet-pulse-settle .sessionDae-pet-figure { animation: sessionDae-pet-settle ${Assistant_659_S7.settle}ms ease-out 1; }
.sessionDae-pet-pulse-hop .sessionDae-pet-arm { animation: sessionDae-pet-wave ${Assistant_659_S7.hop}ms ease-in-out 1; }
.sessionDae-pet-pulse-hop .sessionDae-pet-shadow { animation: sessionDae-pet-shadow-hop ${Assistant_659_S7.hop}ms ease-out 1; }
.sessionDae-pet-pulse-jump .sessionDae-pet-shadow { animation: sessionDae-pet-shadow-jump ${Assistant_659_S7.jump}ms ease-in-out 1; }
.sessionDae-pet-still .sessionDae-pet-figure, .sessionDae-pet-still .sessionDae-pet-arm, .sessionDae-pet-still .sessionDae-pet-shadow { animation: none !important; }
`;

// ── FunctionDeclaration · PetPulseView
function PetPulseView({
  state: e,
  pulse: t = null,
  pulseKey: n = 0
}) {
  let [r, i] = React.useState(!1),
    a = function () {
      try {
        return typeof window < `u` && window.matchMedia?.(`(prefers-reduced-motion: reduce)`).matches === !0;
      } catch {
        return !1;
      }
    }(),
    o = !a && (e === `idle` || e === `thinking` || e === `attention`);
  React.useEffect(() => {
    if (o) return Helper_1259_mY(i, {
      setTimeout: (e, t) => window.setTimeout(e, t),
      clearTimeout: e => window.clearTimeout(e)
    });
  }, [o]);
  let s = e === `attention`,
    c = Assistant_659_x7.raisedArm,
    l = [`sessionDae-pet-stage`, `sessionDae-pet-anim-${e}`, t ? `sessionDae-pet-pulse-${t}` : ``, a ? `sessionDae-pet-still` : ``].filter(Boolean).join(` `);
  return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`style`, {
      children: PetAnimAttention
    }), jsxRuntime.jsxs(`div`, {
      className: l,
      "data-pet-state": e,
      "aria-hidden": `true`,
      children: [jsxRuntime.jsx(`span`, {
        className: `sessionDae-pet-shadow${e === `dragging` ? ` is-dragging` : ``}`
      }), jsxRuntime.jsxs(`div`, {
        className: `sessionDae-pet-figure${e === `dragging` ? ` is-dragging` : ``}`,
        children: [jsxRuntime.jsx(`img`, {
          className: `sessionDae-pet-body`,
          src: Assistant_659_v7,
          alt: ``,
          draggable: !1,
          style: {
            zIndex: s ? 1 : 2
          }
        }), jsxRuntime.jsx(`img`, {
          className: `sessionDae-pet-body`,
          src: Assistant_659_y7,
          alt: ``,
          draggable: !1,
          style: {
            zIndex: s ? 2 : 1
          }
        }), s ? jsxRuntime.jsx(`img`, {
          className: `sessionDae-pet-arm`,
          src: Assistant_659_b7,
          alt: ``,
          draggable: !1,
          style: {
            left: `${c.left}%`,
            top: `${c.top}%`,
            width: `${c.width}%`,
            transform: `rotate(${c.rotate}deg)`,
            zIndex: 3
          }
        }) : null, jsxRuntime.jsx(PetEyesView, {
          state: e,
          blink: r && o
        })]
      }, n)]
    })]
  });
}

// ── VariableDeclaration · PetPopRowMain
var PetPopRowMain = `
.sessionDae-pet {
  position: fixed;
  z-index: 100050;
  cursor: grab;
  touch-action: none;
  outline: none;
  /* a long press on a phone must open the menu, not the system's text selection / callout */
  -webkit-touch-callout: none;
  user-select: none;
  -webkit-user-select: none;
}
.sessionDae-pet:active { cursor: grabbing; }
.sessionDae-pet:focus-visible { outline: 2px solid rgba(var(--sessionDae-primary-rgb), 0.6); outline-offset: 4px; border-radius: 50%; }
.sessionDae-pet-badge {
  position: absolute; top: -3%; right: -2%;
  min-width: 32%; height: 32%;
  padding: 0 7%;
  border-radius: 999px;
  background: ${DESIGN_TOKENS.warning};
  color: ${DESIGN_TOKENS.on_primary};
  box-shadow: 0 0 0 1.5px ${DESIGN_TOKENS.canvas};
  font-size: 12px; font-weight: 700; line-height: 1;
  display: flex; align-items: center; justify-content: center;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}
.sessionDae-pet-bubble {
  position: absolute; bottom: 106%; left: 50%;
  transform: translate(-50%, 3px);
  max-width: 280px;
  padding: 5px 10px;
  border-radius: 10px;
  border: 1px solid ${DESIGN_TOKENS.hairline};
  background: ${DESIGN_TOKENS.surface_pearl};
  color: ${DESIGN_TOKENS.ink};
  font-size: 12px; line-height: 1.4;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  box-shadow: 0 4px 14px rgba(var(--sessionDae-overlay-rgb), 0.12);
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.15s ease 0.45s, transform 0.15s ease 0.45s;
}
.sessionDae-pet-bubble.is-below { bottom: auto; top: 106%; transform: translate(-50%, -3px); }
.sessionDae-pet:hover .sessionDae-pet-bubble, .sessionDae-pet:focus-visible .sessionDae-pet-bubble { opacity: 1; transform: translate(-50%, 0); }
/* a finger cannot hover: the hint shows for a moment after a tap, at once */
.sessionDae-pet.is-touched .sessionDae-pet-bubble, .sessionDae-pet.is-touched .sessionDae-pet-bubble.is-below { opacity: 1; transform: translate(-50%, 0); transition-delay: 0s; }
.sessionDae-pet.is-busy .sessionDae-pet-bubble { opacity: 0; transition: none; }
/* the options menu's handle for a finger (no right click): shown with the hint after a tap */
.sessionDae-pet-more {
  position: fixed;
  z-index: 100050;
  width: 30px; height: 30px;
  padding: 0;
  border-radius: 50%;
  border: 1px solid ${DESIGN_TOKENS.hairline};
  background: ${DESIGN_TOKENS.surface_pearl};
  color: ${DESIGN_TOKENS.ink};
  box-shadow: 0 4px 14px rgba(var(--sessionDae-overlay-rgb), 0.12);
  font-size: 18px; line-height: 1;
  cursor: pointer;
}
.sessionDae-pet-more:focus-visible { outline: 2px solid rgba(var(--sessionDae-primary-rgb), 0.6); outline-offset: 2px; }
.sessionDae-pet-pop {
  position: fixed;
  z-index: 100051;
  min-width: 168px;
  max-width: 300px;
  padding: 4px;
  border-radius: 10px;
  border: 1px solid ${DESIGN_TOKENS.hairline};
  background: ${DESIGN_TOKENS.surface_pearl};
  color: ${DESIGN_TOKENS.ink};
  font-size: 12.5px;
  box-shadow: 0 6px 20px rgba(var(--sessionDae-overlay-rgb), 0.16);
}
.sessionDae-pet-pop-head { padding: 5px 9px 3px; font-size: 11px; color: ${DESIGN_TOKENS.ink_muted_48}; }
.sessionDae-pet-pop-row {
  display: flex; align-items: center; gap: 8px;
  width: 100%;
  padding: 6px 9px;
  border: none; border-radius: 7px;
  background: transparent;
  color: ${DESIGN_TOKENS.ink};
  font-size: 12.5px; text-align: left;
  cursor: pointer;
}
.sessionDae-pet-pop-row:hover, .sessionDae-pet-pop-row:focus-visible { background: rgba(var(--sessionDae-overlay-rgb), 0.06); outline: none; }
.sessionDae-pet-pop-row-main { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sessionDae-pet-pop-row-mark { width: 1.2em; color: ${DESIGN_TOKENS.primary}; font-weight: 700; }
`;

// ── FunctionDeclaration · PetPopRowMainView
function PetPopRowMainView() {
  let e = useAssistantStore(),
    t = React.useMemo(() => e.agents.find(t => t.name === e.agent) ?? null, [e.agents, e.agent]),
    n = React.useMemo(() => SessionDelete_2(t, e.requests, e.approvals, Date.now(), {
      memory_seen_at: Helper_306_gf(e.agent)
    }), [t, e.requests, e.approvals, e.agent]),
    r = React.useMemo(() => {
      var e = n,
        t = e.slice(0, 6).map(e => ({
          key: e.key,
          kind: e.kind,
          title: e.title,
          detail: e.detail,
          request_id: e.request_id ?? null,
          session_id: e.session_id ?? null
        }));
      return {
        count: e.length,
        single: e.length === 1 ? t[0] : null,
        list: t
      };
    }, [n]),
    [i, a] = React.useState(Helper_332_xp);
  React.useEffect(() => Helper_334_Cp(() => a(Helper_332_xp())), []);
  let o = Util_1249_tY[i.size],
    [s, c] = React.useState(() => i.position == null ? Helper_1250_rY(o, Helper_1264_bY()) : Helper_1251_iY(i.position, o, Helper_1264_bY())),
    [l, d] = React.useState(!1),
    [f, m] = React.useState(!1),
    [h, g] = React.useState(null),
    [_, v] = React.useState(null),
    [y, b] = React.useState(null),
    x = React.useRef(Util_1245_wJ),
    S = React.useRef(null),
    C = React.useRef(Date.now()),
    w = React.useRef(Date.now()),
    [, T] = React.useState(0);
  React.useEffect(() => {
    let e = setInterval(() => T(e => e + 1), Util_1263_vY);
    return () => clearInterval(e);
  }, []);
  let E = Date.now(),
    D = Helper_1194_yK(t, E, e.reachable);
  D && (C.current = E);
  let O = function (e, t, n) {
      return n ? {
        success_now: e != null && t > e,
        baseline: t
      } : {
        success_now: !1,
        baseline: null
      };
    }(S.current, Helper_1247_EJ(e.requests), e.lists_agent === e.agent),
    k = O.success_now;
  S.current = O.baseline;
  let A = Helper_1246_TJ(x.current, {
    dragging: l,
    hover: f,
    working: D,
    attention: r.count,
    success_now: k,
    last_activity_ms: C.current,
    last_interaction_ms: w.current,
    now_ms: E
  });
  A.entered && (A.state === `attention` ? b({
    kind: `hop`,
    key: E
  }) : A.state === `success` && b({
    kind: `jump`,
    key: E
  })), x.current = A;
  let j = A.state;
  React.useEffect(() => {
    if (y == null) return;
    let e = y.kind === `hop` ? Assistant_659_S7.hop : y.kind === `jump` ? Assistant_659_S7.jump : Assistant_659_S7.settle,
      t = setTimeout(() => b(e => e?.key === y.key ? null : e), e + 60);
    return () => clearTimeout(t);
  }, [y]), React.useEffect(() => {
    let e = () => c(e => Helper_1251_iY(e, o, Helper_1264_bY()));
    return window.addEventListener(`resize`, e), () => window.removeEventListener(`resize`, e);
  }, [o]), React.useEffect(() => {
    c(e => i.position == null ? Helper_1250_rY(o, Helper_1264_bY()) : Helper_1251_iY(i.position, o, Helper_1264_bY()));
  }, [i.position, o]), React.useEffect(() => {
    if (h == null) return;
    let e = e => {
        var t;
        let n = e.target;
        ((t = n?.closest ? n : null) == null || t.closest(`.sessionDae-pet-pop, .sessionDae-pet`) == null) && g(null);
      },
      t = e => {
        e.key === `Escape` && g(null);
      };
    return document.addEventListener(`pointerdown`, e, !0), document.addEventListener(`keydown`, t), () => {
      document.removeEventListener(`pointerdown`, e, !0), document.removeEventListener(`keydown`, t);
    };
  }, [h]);
  let M = React.useRef(Helper_1254_cY()),
    N = React.useRef(null),
    P = React.useRef(Helper_1252_oY()),
    ee = React.useRef(null),
    F = React.useRef(null),
    te = React.useRef(0),
    ne = () => {
      F.current != null && clearTimeout(F.current), F.current = null;
    };
  React.useEffect(() => ne, []);
  let re = e => {
      if (e.button !== 0 && e.pointerType === `mouse`) return;
      let t = M.current;
      if (function (e, t, n, r, i, a, o, s) {
        return e.press == null && (e.press = {
          id: t,
          x: n,
          y: r,
          px: i,
          py: a,
          moved: !1,
          held: !1,
          type: o,
          started_ms: s
        }, !0);
      }(t, e.pointerId, e.clientX, e.clientY, s.x, s.y, e.pointerType, Date.now())) {
        if (w.current = Date.now(), N.current = e.pointerType, function (e) {
          e.suppress = !1;
        }(P.current), ne(), e.pointerType !== `mouse`) {
          let n = e.clientX,
            r = e.clientY;
          F.current = setTimeout(() => {
            F.current = null, function (e, t) {
              let n = e.press;
              return n == null || !function (e, t, n) {
                return e !== `mouse` && !t && n >= 450;
              }(n.type, n.moved, t - n.started_ms) ? !1 : (n.held = !0, !0);
            }(t, Date.now()) && (Helper_1253_sY(P.current), m(!0), te.current = Date.now(), v({
              x: n,
              y: r
            }), g(`context`));
          }, 450);
        }
        e.currentTarget.setPointerCapture(e.pointerId);
      }
    },
    ie = e => {
      let t = Helper_1255_lY(M.current, e.pointerId, e.clientX, e.clientY);
      if (t == null) return;
      let n = M.current.press;
      if (n == null || (t.drag_started && (ne(), Helper_1253_sY(P.current), d(!0), g(null)), !n.moved)) return;
      let r = Helper_1251_iY({
        x: n.px + t.dx,
        y: n.py + t.dy
      }, o, Helper_1264_bY());
      ee.current = r, c(r);
    },
    ae = e => {
      let t = function (e, t) {
        let n = e.press;
        return n == null || n.id !== t ? `ignored` : (e.press = null, e.dragging = !1, n == null ? `none` : n.moved ? `drag` : n.held ? `long-press` : `click`);
      }(M.current, e.pointerId);
      if (t === `ignored` || (ne(), d(!1), t !== `drag`)) return;
      b({
        kind: `settle`,
        key: Date.now()
      });
      let n = ee.current;
      ee.current = null, n != null && Helper_333_Sp({
        position: n
      });
    },
    oe = e => {
      Helper_1256_uY(M.current, e.pointerId) && (ne(), d(!1));
    };
  React.useEffect(() => {
    let e = () => {
      let e = M.current;
      e.press != null && Helper_1256_uY(e, e.press.id) && (ne(), d(!1));
    };
    return window.addEventListener(`blur`, e), () => window.removeEventListener(`blur`, e);
  }, []);
  let se = e => {
      g(null);
      let t = e.session_id == null ? void 0 : useSessionStore.getState().sessions.find(t => t.id === e.session_id);
      t == null ? useAssistantStore.getState().Open(e.request_id) : Helper_682_uS(t);
    },
    [ce, le] = React.useState(!1);
  React.useEffect(() => {
    if (!ce) return;
    let e = setTimeout(() => le(!1), Util_1252_aY);
    return () => clearTimeout(e);
  }, [ce]);
  let ue = e => {
      w.current = Date.now(), v(e), g(e => Helper_1257_dY(e, `context`));
    },
    de = () => {
      var e, t;
      if (!function (e) {
        let t = !e.suppress;
        return e.suppress = !1, t;
      }(P.current)) return;
      w.current = Date.now(), (e = N.current) != null && e !== `mouse` && le(!0);
      let n = (t = r).single == null ? t.count > 1 ? `list` : `assistant` : `task`;
      n === `task` ? se(r.single) : n === `list` ? g(e => Helper_1257_dY(e, `tasks`)) : useAssistantStore.getState().Open();
    },
    fe = e => {
      e.preventDefault(), h === `context` && Date.now() - te.current < 700 || (w.current = Date.now(), v({
        x: e.clientX,
        y: e.clientY
      }), g(e => Helper_1257_dY(e, `context`)));
    },
    pe = e => {
      let t = Helper_1264_bY();
      if (h === `context` && _ != null) return {
        left: Math.max(8, Math.min(_.x, t.w - e - 8)),
        top: Math.max(8, Math.min(_.y, t.h - 230))
      };
      let n = s.y < 96;
      return {
        left: Math.max(8, Math.min(s.x + o - e, t.w - e - 8)),
        ...(n ? {
          top: s.y + o + 6
        } : {
          bottom: t.h - s.y + 6
        })
      };
    },
    me = r.count > 0 ? `智能伙伴：${r.count} 件事需要你处理` : `智能伙伴：${Helper_1248_eY(j, r)}`,
    he = ce && !(l || h != null);
  return jsxRuntime.jsxs(jsxRuntime.Fragment, {
    children: [jsxRuntime.jsx(`style`, {
      children: PetPopRowMain
    }), jsxRuntime.jsxs(`div`, {
      className: `sessionDae-pet${l ? ` is-busy` : h == null ? he ? ` is-touched` : `` : ` is-busy`}`,
      style: {
        left: s.x,
        top: s.y,
        width: o,
        height: o
      },
      role: `button`,
      tabIndex: 0,
      "aria-label": me,
      "data-pet-state": j,
      onPointerDown: re,
      onPointerMove: ie,
      onPointerUp: ae,
      onPointerCancel: oe,
      onLostPointerCapture: oe,
      onPointerEnter: () => m(!0),
      onPointerLeave: () => m(!1),
      onClick: de,
      onContextMenu: fe,
      onKeyDown: e => {
        e.key === `Enter` || e.key === ` ` ? (e.preventDefault(), de()) : (e.key === `ContextMenu` || e.shiftKey && e.key === `F10`) && (e.preventDefault(), v({
          x: s.x + o / 2 - 84,
          y: s.y + o / 2
        }), g(e => Helper_1257_dY(e, `context`)));
      },
      children: [jsxRuntime.jsx(PetPulseView, {
        state: j,
        pulse: y?.kind ?? null,
        pulseKey: y?.key ?? 0
      }), r.count > 0 ? jsxRuntime.jsx(`span`, {
        className: `sessionDae-pet-badge`,
        "aria-hidden": `true`,
        children: r.count > 99 ? `99+` : r.count
      }) : null, jsxRuntime.jsx(`span`, {
        className: `sessionDae-pet-bubble${s.y < 96 ? ` is-below` : ``}`,
        children: Helper_1248_eY(j, r)
      })]
    }), he ? jsxRuntime.jsx(`button`, {
      type: `button`,
      className: `sessionDae-pet-more`,
      "aria-label": `伙伴选项`,
      title: `伙伴选项`,
      style: {
        left: Math.max(8, s.x + o - 15),
        top: Math.max(8, s.y - 15)
      },
      onClick: () => ue({
        x: s.x + o - 15,
        y: s.y + 15
      }),
      children: `⋯`
    }) : null, h === `tasks` ? jsxRuntime.jsxs(`div`, {
      className: `sessionDae-pet-pop`,
      role: `menu`,
      "aria-label": `需要你处理的事`,
      style: pe(260),
      children: [jsxRuntime.jsxs(`div`, {
        className: `sessionDae-pet-pop-head`,
        children: [r.count, ` 件事需要你处理`]
      }), r.list.map(e => jsxRuntime.jsx(`button`, {
        type: `button`,
        role: `menuitem`,
        className: `sessionDae-pet-pop-row`,
        onClick: () => se(e),
        children: jsxRuntime.jsx(`span`, {
          className: `sessionDae-pet-pop-row-main`,
          title: e.detail,
          children: e.title
        })
      }, e.key))]
    }) : null, h === `context` ? jsxRuntime.jsxs(`div`, {
      className: `sessionDae-pet-pop`,
      role: `menu`,
      "aria-label": `智能伙伴选项`,
      style: pe(168),
      children: [jsxRuntime.jsx(`button`, {
        type: `button`,
        role: `menuitem`,
        className: `sessionDae-pet-pop-row`,
        onClick: () => void useAssistantStore.getState().Open(),
        children: jsxRuntime.jsx(`span`, {
          className: `sessionDae-pet-pop-row-main`,
          children: `打开智能伙伴页`
        })
      }), jsxRuntime.jsx(`div`, {
        className: `sessionDae-pet-pop-head`,
        children: `大小`
      }), Util_1263_yY.map(e => jsxRuntime.jsxs(`button`, {
        type: `button`,
        role: `menuitemradio`,
        "aria-checked": i.size === e,
        className: `sessionDae-pet-pop-row`,
        onClick: () => {
          Helper_333_Sp({
            size: e
          });
        },
        children: [jsxRuntime.jsxs(`span`, {
          className: `sessionDae-pet-pop-row-main`,
          children: [Util_1249_nY[e], `（`, Util_1249_tY[e], `px）`]
        }), jsxRuntime.jsx(`span`, {
          className: `sessionDae-pet-pop-row-mark`,
          children: i.size === e ? `✓` : ``
        })]
      }, e)), jsxRuntime.jsx(`button`, {
        type: `button`,
        role: `menuitem`,
        className: `sessionDae-pet-pop-row`,
        onClick: () => {
          Helper_333_Sp({
            position: null
          }), g(null);
        },
        children: jsxRuntime.jsx(`span`, {
          className: `sessionDae-pet-pop-row-main`,
          children: `回到默认位置`
        })
      }), jsxRuntime.jsx(`button`, {
        type: `button`,
        role: `menuitem`,
        className: `sessionDae-pet-pop-row`,
        onClick: () => {
          Helper_333_Sp({
            enabled: !1
          }), g(null);
        },
        children: jsxRuntime.jsx(`span`, {
          className: `sessionDae-pet-pop-row-main`,
          children: `隐藏伙伴`
        })
      })]
    }) : null]
  });
}

// ── FunctionDeclaration · Component_1267
export function Component_1267() {
  let e = useAssistantStore(e => e.available),
    t = useAssistantStore(e => e.pet_shell),
    [n, r] = React.useState(Helper_332_xp);
  React.useEffect(() => Helper_334_Cp(() => r(Helper_332_xp())), []);
  let i = e === !0 && n.enabled,
    a = t != null;
  return React.useEffect(() => {
    i && !a && useAssistantStore.getState().LoadPetShell();
  }, [i, a]), !i || t == null || t.desktop === !0 ? null : jsxRuntime.jsx(PetPopRowMainView, {});
}

// ── FunctionDeclaration · Helper_1269_TY
export function Helper_1269_TY() {
  let e = useAssistantStore(e => e.agent),
    t = useAssistantStore(e => e.agents),
    n = useAssistantStore(e => e.requests),
    r = useAssistantStore(e => e.approvals),
    i = useAssistantStore(e => e.lists_agent),
    a = React.useMemo(() => t.find(t => t.name === e) ?? null, [t, e]),
    o = React.useMemo(() => SessionDelete_2(a, n, r, Date.now(), {
      memory_seen_at: Helper_306_gf(e)
    }), [a, n, r, e]),
    s = React.useRef(null),
    c = React.useRef(0);
  return React.useEffect(() => {
    let t = Helper_307_f(s.current, e, i, o, Helper_299_of());
    s.current = t.next;
    let n = typeof document < `u` && document.visibilityState === `hidden`,
      r = Helper_310_bf(o);
    if (c.current = r, Helper_303_pf(n ? r : 0), t.next == null) return;
    let a = n && typeof Notification < `u` && Notification.permission === `granted` ? (e, t, n) => {
      let r = new Notification(e, {
          body: t,
          tag: n
        }),
        i = null;
      return {
        get onclick() {
          return i;
        },
        set onclick(e) {
          i = e, r.onclick = e == null ? null : t => e(t);
        },
        close: () => r.close()
      };
    } : null;
    Standby_(t.send, a, e => {
      useAssistantStore.getState().Open(e ?? void 0);
    });
  }, [o, e, i]), React.useEffect(() => {
    if (typeof document > `u`) return;
    let e = () => {
      Helper_303_pf(document.visibilityState === `visible` ? 0 : c.current);
    };
    return document.addEventListener(`visibilitychange`, e), () => {
      document.removeEventListener(`visibilitychange`, e), Helper_303_pf(0);
    };
  }, []), React.useEffect(() => {
    let e = setInterval(() => {
      let e = useAssistantStore.getState();
      Helper_308_vf(e.open, e.agent, Helper_299_of(), e.available, e.reachable) && e.Refresh();
    }, Util_1268_wY);
    return () => clearInterval(e);
  }, []), null;
}
