// sessionDae/client/src/modules/settings/part-1.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：settings — 设置：主题与 UI 偏好、模型与默认 effort、Codex/子代理模型、助手开关、重启。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { useAssistantStore } from "../assistant/part-1.ts";
import { WithLogin_, useAuthStore } from "../auth/part-1.ts";
import { OverlayRgb_d9 } from "../auth/part-2.ts";
import { Composer_638_K, Helper_634_b5, SessionModel_ } from "../composer/part-1.ts";
import { Helper_235_nl } from "../i18n/part-1.ts";
import { Icon } from "../icons/part-1.ts";
import { Input } from "../importer/part-1.ts";
import { ApiFetch, GetPathNodeId_ } from "../nodes/part-1.ts";
import { SessionNewSession_2 } from "../sessions/part-1.ts";
import { Helper_13_x, Helper_14_S, Helper_15_C, Helper_372_mg, Helper_381_i, Helper_383_o, Helper_384_s, IsValidUiPrefs_, NormalizeUiPrefVersion_ } from "../shared/part-1.ts";
import { Helper_616_Tx, Helper_618_e5, Helper_619_t5, Helper_620_n5, Helper_624_s5, Helper_625_c5, Helper_626_l5, Helper_627_u5, Helper_635_x5, ModelSelect_Cx, ModelSelect_bx, ModelSelect_wx, ModelSelect_xx, ModelSelect_yx, OverlayRgb, Util_653_u7 } from "../shared/part-2.ts";
import { DESIGN_TOKENS } from "../shared/tokens.ts";
import { CreateStore_, useConnectionStore, useModelsStore } from "../store/part-1.ts";
import { Helper_362_ig, THEMES, THEME_IDS, Transcript_361_gh } from "../transcript/part-1.ts";
import { DefaultUiPrefs_, NormalizeUiPrefs_ } from "../workspace/part-1.ts";

// ── VariableDeclaration · PROVIDER_LABELS
var PROVIDER_LABELS = {
  "claude-code": `Claude Code`,
  codex: `Codex`
};

// 比较两份 effort 映射（忽略键顺序）；设置页仅在点击「保存」时才回写后端。
function SameEffortMap_(a, b) {
  let norm = e => Object.entries(e && typeof e == `object` ? e : {})
    .filter(([, v]) => typeof v == `string` && v.trim() !== ``)
    .sort(([x], [y]) => x < y ? -1 : x > y ? 1 : 0);
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

// 归一化应用自有模型设置（/api/model-settings 的简单前端格式）。
function NormalizeModelSettingsClient_(raw) {
  let claude = raw?.claude && typeof raw.claude == `object` ? raw.claude : {},
    models = claude.models && typeof claude.models == `object` ? claude.models : {},
    efforts = {},
    raw_efforts = claude.efforts && typeof claude.efforts == `object` && !Array.isArray(claude.efforts) ? claude.efforts : {};
  for (let [k, v] of Object.entries(raw_efforts)) {
    let key = typeof k == `string` ? k.trim() : ``,
      val = typeof v == `string` ? v.trim() : ``;
    key && val && (efforts[key] = val);
  }
  let codex = raw?.codex && typeof raw.codex == `object` ? raw.codex : {};
  return {
    claude: {
      main_model: typeof claude.main_model == `string` ? claude.main_model.trim() : ``,
      models: {
        opus: typeof models.opus == `string` ? models.opus.trim() : ``,
        sonnet: typeof models.sonnet == `string` ? models.sonnet.trim() : ``,
        haiku: typeof models.haiku == `string` ? models.haiku.trim() : ``
      },
      efforts
    },
    codex: {
      model: typeof codex.model == `string` ? codex.model.trim() : ``
    }
  };
}

// 生成模型下拉选项（可带「未设置」空项；当前值不在模型目录时保留并标注）。
function ModelOptionList_(models, value, unsetLabel) {
  let opts = unsetLabel ? [{
      value: ``,
      label: unsetLabel
    }] : [],
    seen = new Set();
  for (let m of Array.isArray(models) ? models : []) {
    if (!m || typeof m.id != `string` || !m.id || seen.has(m.id)) continue;
    seen.add(m.id), opts.push({
      value: m.id,
      label: m.display_name || m.id
    });
  }
  let current = typeof value == `string` ? value.trim() : ``;
  return current && !seen.has(current) && opts.push({
    value: current,
    label: `${current}（不在模型目录中）`
  }), opts;
}

// ── FunctionDeclaration · SessionFile_
export function SessionFile_(e, t) {
  let n = t.replace(/^\uFEFF/, ``).trim(),
    r;
  if (!n) throw Error(`文件为空，请选择含有对话的文件。`);
  try {
    r = JSON.parse(n);
  } catch {
    r = [];
    for (let [e, t] of n.split(/\r?\n/).entries()) if (t.trim()) try {
      r.push(JSON.parse(t));
    } catch {
      throw Error(`第 ` + (e + 1) + ` 行无法解析，请选择 JSON 或 JSONL 格式的会话文件。`);
    }
  }
  let i = Array.isArray(r) ? r : Array.isArray(r?.messages) ? r.messages : [r],
    a = typeof r?.cwd == `string` ? r.cwd : ``,
    o = typeof r?.title == `string` ? r.title : ``,
    s = [],
    c = [];
  function l(e, t, n) {
    if (t !== `user` && t !== `assistant`) return;
    let r = (Array.isArray(n) ? n : [n]).map(e => typeof e == `string` ? e : [`input_text`, `output_text`, `text`].includes(e?.type) && typeof e.text == `string` ? e.text : ``).filter(Boolean).join(`
`).trim();
    r && (t === `user` && /^(?:<environment_context>|<permissions instructions>|<local-command-caveat>|<local-command-stdout>|# AGENTS\.md instructions for )/i.test(r) || e.push({
      role: t,
      text: r
    }));
  }
  for (let t of i) {
    if (!t || typeof t != `object` || (!a && typeof t.cwd == `string` && (a = t.cwd), t.type === `custom-title` && typeof t.customTitle == `string` && (o = t.customTitle), t.isMeta || t.isSidechain)) continue;
    let n = t.payload;
    e === `codex` && n ? (!a && typeof n.cwd == `string` && (a = n.cwd), t.type === `response_item` && n.type === `message` && l(s, n.role, n.content), t.type === `event_msg` && [`user_message`, `agent_message`].includes(n.type) && l(c, n.type === `user_message` ? `user` : `assistant`, n.message)) : e === `claude-code` && t.message && [`user`, `assistant`].includes(t.type) ? l(s, t.message.role || t.type, t.message.content) : t.role && l(s, t.role, t.content ?? t.text);
  }
  let u = s.length ? s : c;
  if (!u.length) throw Error(`没有识别到对话文本，请检查来源和文件格式。`);
  let d = a.split(/[\\/]/).filter(Boolean).pop() || PROVIDER_LABELS[e],
    f = u.find(e => e.role === `user`) || u[0];
  return {
    messages: u,
    project: d.slice(0, 60),
    name: (o.trim() || f.text.split(`
`)[0]).slice(0, 60)
  };
}

// ── VariableDeclaration · ICON_PATHS
export var ICON_PATHS = {
  restoreSession: `M4 4v5h5M4.4 9a8.5 8.5 0 1 1-.3 5.5M12 7.5V12l3 2`,
  importFile: `M12 3v12m-5-5 5 5 5-5M4 15v4q0 2 2 2h12q2 0 2-2v-4`,
  pin: `M15 3l6 6-3 1-4 5-1 5-9-9 5-1 5-4zM8.5 15.5 3 21`,
  focus: `M9 4H5q-1 0-1 1v4M15 4h4q1 0 1 1v4M4 15v4q0 1 1 1h4M20 15v4q0 1-1 1h-4M9 12h6`,
  density: `M4 5h16M4 10h16M4 15h16M4 20h16`,
  expand: `M14 4h6v6M20 4l-7 7M10 20H4v-6m0 6 7-7`,
  shrink: `M20 4l-6 6m0-6v6h6M4 20l6-6m0 6v-6H4`,
  quote: `M10 11H5q0-4 4-6M5 11v7h6v-7zM20 11h-5q0-4 4-6m-4 6v7h6v-7z`,
  settings: `M4 7h4m4 0h8M4 17h8m4 0h4M12 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M16 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0`,
  keyboard: `M2 5h20v14H2zM5 9h.3m3 0h.3m3 0h.3m3 0h.3m3 0h.3M5 12h.3m3 0h.3m3 0h.3m3 0h.3m3 0h.3M8 15h8`,
  chat: `M21 12a9 9 0 0 1-13 8l-6 1 2-5a9 9 0 1 1 17-4M8 10h8m-8 4h5`,
  check: `M5 12l4 4L19 6`,
  copy: `M9 8h12v13H9zM5 16H3V3h12v2`,
  down: `M5 9l7 7 7-7`,
  edit: `M12 4H5q-2 0-2 2v13q0 2 2 2h13q2 0 2-2v-7M10 14l1-4 8-8 3 3-8 8z`,
  file: `M5 2h9l5 5v15H5zM14 2v6h5M9 12h6m-6 4h5`,
  folder: `M2 7V5q0-2 2-2h5l3 3h8q2 0 2 2v10q0 2-2 2H4q-2 0-2-2zM3 10h18`,
  folderPlus: `M3 7V5q0-1 1-1h6l2 3h8q1 0 1 1v11q0 1-1 1H4q-1 0-1-1ZM9 13h6m-3-3v6`,
  help: `M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M9 9a3 3 0 1 1 4 3c-1 .5-1 1-1 2m0 3h.01`,
  history: `M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v6l4 2`,
  info: `M12 7h.01M12 11v6M12 2a10 10 0 1 1 0 20 10 10 0 1 1 0-20`,
  left: `M4 3.5h16q2 0 2 2v13q0 2-2 2H4q-2 0-2-2v-13q0-2 2-2M9 4v16`,
  more: `M5 12h.2m6.7 0h.2m6.7 0h.2`,
  play: `M7 4l12 8-12 8z`,
  plus: `M12 4v16M4 12h16`,
  restart: `M20 5v6h-6M20 11a8 8 0 1 0-1.5 6.2`,
  right: `M9 5l7 7-7 7`,
  screen: `M2 4h20v13H2zM12 17v4m-4 0h8`,
  search: `M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0m-2 6 6 6`,
  shield: `M12 2l8 3v6q0 7-8 11-8-4-8-11V5zM8 11l3 3 5-5`,
  side: `M4 3.5h16q2 0 2 2v13q0 2-2 2H4q-2 0-2-2v-13q0-2 2-2M15 4v16`,
  stop: `M5 5h14v14H5z`,
  terminal: `M4 4h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2M6 9l3 3-3 3m6 0h5`,
  paperclip: `M20 11.5 11.5 20a6 6 0 0 1-8.5-8.5l9-9a4 4 0 0 1 5.66 5.66L8.8 17a2 2 0 0 1-2.83-2.83L14 6.14`,
  download: `M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5`,
  trash: `M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7`,
  up: `M12 20V4m-7 7 7-7 7 7`,
  x: `M5 5l14 14M5 19 19 5`
};

// ── FunctionDeclaration · ApplyThemeToDocument_
export function ApplyThemeToDocument_(e) {
  if (typeof document > `u`) return;
  let t = document.documentElement;
  t.dataset.theme = e, t.style.colorScheme = THEMES[e].color_scheme;
  let n = document.querySelector(`meta[name="theme-color"]`);
  n || ((n = document.createElement(`meta`)).setAttribute(`name`, `theme-color`), document.head.appendChild(n)), n.setAttribute(`content`, THEMES[e].shell.canvas);
}

// ── VariableDeclaration · UI_PREFS_STORAGE_KEY, UiPrefs_bg, UiPrefs_xg, UiPrefs_Sg, UiPrefs_Cg, UiPrefs_wg, UiPrefs_Tg, UiPrefs_Eg, …
export var UI_PREFS_STORAGE_KEY = `sessionDae-ui-prefs`,
  UiPrefs_bg = 300,
  UiPrefs_xg = 200,
  UiPrefs_Sg = 500,
  UiPrefs_Cg = 260,
  UiPrefs_wg = 64,
  UiPrefs_Tg = 64,
  UiPrefs_Eg = 64,
  UiPrefs_e = 2;

// ── FunctionDeclaration · Helper_379_n
export function Helper_379_n(e) {
  return typeof e != `number` || !Number.isFinite(e) ? UiPrefs_Cg : Math.min(UiPrefs_Sg, Math.max(UiPrefs_xg, Math.round(e)));
}

// ── FunctionDeclaration · Helper_385_c
export function Helper_385_c(e) {
  if (!Array.isArray(e)) return [];
  let t = new Set(),
    n = [];
  for (let r of e) {
    if (typeof r != `string`) continue;
    let e = r.startsWith(`/`) ? r.slice(1) : r;
    if (e.length !== 0 && !t.has(e) && (t.add(e), n.push(e), n.length >= UiPrefs_wg)) break;
  }
  return n;
}

// ── FunctionDeclaration · Helper_386_l
export function Helper_386_l(e) {
  if (!Array.isArray(e)) return [];
  let t = new Set(),
    n = [];
  for (let r of e) {
    if (typeof r != `string`) continue;
    let e = r.trim();
    if (e.length !== 0 && !t.has(e) && !(e.length > UiPrefs_Eg) && (t.add(e), n.push(e), n.length >= UiPrefs_Tg)) break;
  }
  return n;
}

// ── FunctionDeclaration · ReadUiPrefs_
export function ReadUiPrefs_() {
  try {
    let e = localStorage.getItem(UI_PREFS_STORAGE_KEY);
    if (!e) return DefaultUiPrefs_();
    let t = JSON.parse(e);
    if (!IsValidUiPrefs_(t)) return DefaultUiPrefs_();
    let n = NormalizeUiPrefVersion_(t.ui_version) ? Math.floor(t.ui_version) : 0,
      r = n < 1,
      i = n < 2,
      a = Helper_381_i(DefaultUiPrefs_(), t);
    r && (a.sidebar.collapsed.agents = !0), i && (a.theme = Transcript_361_gh), a.ui_version = Math.max(UiPrefs_e, n);
    let o = NormalizeUiPrefs_(a);
    return (r || i) && Helper_389_f(o), o;
  } catch {
    return DefaultUiPrefs_();
  }
}

// ── FunctionDeclaration · Helper_389_f
function Helper_389_f(e) {
  try {
    localStorage.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify(e));
  } catch {}
}

// ── VariableDeclaration · useUiPrefsStore, UiPrefsUpdate_m, UiPrefsUpdate_h, UiPrefsUpdate_g, useUiPrefsUpdateStore
export var useUiPrefsStore = CreateStore_((e, t) => {
    let n = null;
    function r(e) {
      GetPathNodeId_() === `` ? useConnectionStore.getState().Send({
        type: `ui-prefs-update`,
        patch: e
      }) : ApiFetch(`/api/ui-prefs`, {
        method: `POST`,
        headers: {
          "Content-Type": `application/json`
        },
        body: JSON.stringify(e)
      }).catch(() => {});
    }
    return {
      prefs: ReadUiPrefs_(),
      SetFromServer(n) {
        let r = NormalizeUiPrefs_(n),
          i = t().prefs;
        (function (e, t) {
          return JSON.stringify(e) === JSON.stringify(t);
        })(i, r) || (Helper_389_f(r), e({
          prefs: r
        }), i.theme !== r.theme && ApplyThemeToDocument_(r.theme));
      },
      SetTheme(n) {
        if (!Helper_362_ig(n)) return;
        let i = t().prefs;
        if (i.theme === n) return;
        let a = {
          ...i,
          theme: n
        };
        Helper_389_f(a), e({
          prefs: a
        }), ApplyThemeToDocument_(n), r({
          theme: n
        });
      },
      SetSidebarCollapsed(n, i) {
        let a = t().prefs;
        if (a.sidebar.collapsed[n] === i) return;
        let o = {
          ...a,
          sidebar: {
            ...a.sidebar,
            collapsed: {
              ...a.sidebar.collapsed,
              [n]: i
            }
          }
        };
        Helper_389_f(o), e({
          prefs: o
        }), r({
          sidebar: {
            collapsed: o.sidebar.collapsed,
            width: o.sidebar.width
          }
        });
      },
      SetSidebarWidth(i) {
        let a = Helper_379_n(i),
          o = t().prefs;
        if (o.sidebar.width === a) return;
        let s = {
          ...o,
          sidebar: {
            ...o.sidebar,
            width: a
          }
        };
        Helper_389_f(s), e({
          prefs: s
        }), n && clearTimeout(n), n = setTimeout(() => {
          n = null;
          let e = t().prefs;
          r({
            sidebar: {
              collapsed: e.sidebar.collapsed,
              width: e.sidebar.width
            }
          });
        }, UiPrefs_bg);
      },
      SetSidebarView(n) {
        let i = Helper_384_s(n),
          a = t().prefs;
        if ((a.sidebar.view ?? `status`) === i) return;
        let o = {
          ...a,
          sidebar: {
            ...a.sidebar,
            view: i
          }
        };
        Helper_389_f(o), e({
          prefs: o
        }), r({
          sidebar: {
            view: i
          }
        });
      },
      SetDefaultWorkspace(n) {
        let i = n.trim(),
          a = i.length > 1 ? i.replace(/\/+$/, ``) : i,
          o = t().prefs;
        if (o.workspace.default_root === a) return;
        let s = {
          ...o,
          workspace: {
            ...o.workspace,
            default_root: a
          }
        };
        Helper_389_f(s), e({
          prefs: s
        }), r({
          workspace: {
            default_root: a
          }
        });
      },
      RecordRecentWorkspace(n) {
        let i = t().prefs,
          a = i.workspace.recent ?? [],
          o = function (e, t, n) {
            let r = Helper_15_C(e),
              i = Helper_13_x(t);
            return !i || !Helper_14_S(i) || /[\x00-\x1f]/.test(i) ? r : Helper_15_C([...r, {
              path: i,
              used_at: n
            }]);
          }(a, n, Date.now());
        if (JSON.stringify(a) === JSON.stringify(o)) return;
        let s = {
          ...i,
          workspace: {
            ...i.workspace,
            recent: o
          }
        };
        Helper_389_f(s), e({
          prefs: s
        }), r({
          workspace: {
            recent: o
          }
        });
      },
      SetAgentOrder(n) {
        let i = Helper_383_o(n),
          a = t().prefs,
          o = a.sidebar.agent_order ?? [];
        if (o.length === i.length && o.every((e, t) => e === i[t])) return;
        let s = {
          ...a,
          sidebar: {
            ...a.sidebar,
            agent_order: i
          }
        };
        Helper_389_f(s), e({
          prefs: s
        }), r({
          sidebar: {
            agent_order: i
          }
        });
      },
      PinCommand(n) {
        let i = Helper_372_mg(n),
          a = t().prefs,
          o = a.skill_bar?.order ?? [];
        if (o.includes(i)) return;
        let s = [...o, i],
          c = {
            ...a,
            skill_bar: {
              order: s,
              texts: a.skill_bar?.texts ?? []
            }
          };
        Helper_389_f(c), e({
          prefs: c
        }), r({
          skill_bar: {
            order: s
          }
        });
      },
      UnpinCommand(n) {
        let i = Helper_372_mg(n),
          a = t().prefs,
          o = a.skill_bar?.order ?? [];
        if (!o.includes(i)) return;
        let s = o.filter(e => e !== i),
          c = {
            ...a,
            skill_bar: {
              order: s,
              texts: a.skill_bar?.texts ?? []
            }
          };
        Helper_389_f(c), e({
          prefs: c
        }), r({
          skill_bar: {
            order: s
          }
        });
      },
      PinText(n) {
        let i = n.trim(),
          a = t().prefs,
          o = a.skill_bar?.texts ?? [];
        if (i.length === 0 || i.length > UiPrefs_Eg || o.includes(i)) return;
        let s = [...o, i],
          c = {
            ...a,
            skill_bar: {
              order: a.skill_bar?.order ?? [],
              texts: s
            }
          };
        Helper_389_f(c), e({
          prefs: c
        }), r({
          skill_bar: {
            texts: s
          }
        });
      },
      UnpinText(n) {
        let i = n.trim(),
          a = t().prefs,
          o = a.skill_bar?.texts ?? [];
        if (!o.includes(i)) return;
        let s = o.filter(e => e !== i),
          c = {
            ...a,
            skill_bar: {
              order: a.skill_bar?.order ?? [],
              texts: s
            }
          };
        Helper_389_f(c), e({
          prefs: c
        }), r({
          skill_bar: {
            texts: s
          }
        });
      },
      SetSkillBarAutoHide(n) {
        let i = t().prefs;
        if ((i.skill_bar?.auto_hide ?? !1) === n) return;
        let a = {
          ...i,
          skill_bar: {
            order: i.skill_bar?.order ?? [],
            texts: i.skill_bar?.texts ?? [],
            auto_hide: n
          }
        };
        Helper_389_f(a), e({
          prefs: a
        }), r({
          skill_bar: {
            auto_hide: n
          }
        });
      }
    };
  }),
  UiPrefsUpdate_m = 3,
  UiPrefsUpdate_h = 5e3,
  UiPrefsUpdate_g = 1,
  useUiPrefsUpdateStore = CreateStore_((e, t) => ({
    toasts: [],
    ShowToast(n, r, i = {}) {
      let a = UiPrefsUpdate_g++,
        o = {
          id: a,
          kind: n,
          message: r,
          link: i.link,
          on_retry: i.on_retry
        };
      e(e => {
        let t = [...e.toasts, o];
        return t.length > UiPrefsUpdate_m && t.shift(), {
          toasts: t
        };
      }), setTimeout(() => {
        t().DismissToast(a);
      }, UiPrefsUpdate_h);
    },
    DismissToast(t) {
      e(e => ({
        toasts: e.toasts.filter(e => e.id !== t)
      }));
    }
  }));

// ── FunctionDeclaration · ApiRestart_
export async function ApiRestart_(e, t, n = e => new Promise(t => setTimeout(t, e)), r = () => performance.now()) {
  let i = r() + 6e4,
    a = e => AbortSignal.any([t, AbortSignal.timeout(Math.max(1, Math.ceil(Math.min(e, i - r()))))]),
    o;
  if (t.aborted) return `cancelled`;
  try {
    let t = await e(`/api/restart`, {
      method: `POST`,
      signal: a(1e4)
    });
    if (t.status >= 400 && t.status < 500) return `denied`;
    if (t.ok) o = (await t.json()).instance_id;else if (t.headers.get(`X-Node-Rpc`) === `not_available`) return `denied`;
  } catch {}
  let s = !1,
    c = 0,
    l = 1e3,
    u;
  for (; !t.aborted && r() < i && (await n(Math.min(l + Math.random() * 150, i - r())), !(t.aborted || r() >= i));) try {
    let n = await e(`/api/health?instance=1`, {
      cache: `no-store`,
      signal: a(2e3)
    });
    if (n.status === 401 || n.status === 403) return `denied`;
    if (!n.ok) throw Error(`not ready`);
    let d = await n.json();
    if (!d?.ok) throw Error(`not ready`);
    if (t.aborted || r() >= i) break;
    if (u !== d.instance_id && (c = 0), u = d.instance_id, (o ? u && o !== u : s) && ++c === 2) return `ready`;
    l = 1e3;
  } catch {
    s = !0, c = 0, l = Math.min(5e3, l * 2);
  }
  return t.aborted ? `cancelled` : `unknown`;
}

// ── FunctionDeclaration · ThemeView
export function ThemeView() {
  let e = useUiPrefsStore(e => e.prefs.theme),
    t = useUiPrefsStore(e => e.SetTheme),
    [n, r] = React.useState(!1),
    i = React.useRef(null),
    a = React.useRef(null),
    o = React.useRef(null),
    s = function (e) {
      return THEME_IDS.map(t => ({
        id: t,
        label: THEMES[t].label,
        swatch: {
          base: THEMES[t].shell.primary,
          accent: THEMES[t].shell.canvas
        },
        selected: t === e
      }));
    }(e);
  return React.useEffect(() => {
    if (!n) return;
    function e(e) {
      i.current && !i.current.contains(e.target) && r(!1);
    }
    function t(e) {
      e.key === `Escape` && (r(!1), a.current?.focus());
    }
    return document.addEventListener(`pointerdown`, e), document.addEventListener(`keydown`, t), () => {
      document.removeEventListener(`pointerdown`, e), document.removeEventListener(`keydown`, t);
    };
  }, [n]), React.useEffect(() => {
    n && o.current?.querySelector(`[aria-checked="true"]`)?.focus();
  }, [n]), jsxRuntime.jsxs(`div`, {
    ref: i,
    style: {
      position: `relative`,
      display: `inline-flex`,
      flexShrink: 0
    },
    children: [jsxRuntime.jsx(`button`, {
      ref: a,
      type: `button`,
      className: `sessionDae-btn`,
      style: {
        ...OverlayRgb.button,
        ...(n ? OverlayRgb.button_open : {})
      },
      title: `切换主题`,
      "aria-label": `切换主题`,
      "aria-haspopup": `menu`,
      "aria-expanded": n,
      onClick: () => r(e => !e),
      children: jsxRuntime.jsx(Icon, {
        name: `palette`,
        size: 15
      })
    }), n && jsxRuntime.jsxs(`div`, {
      ref: o,
      role: `menu`,
      "aria-label": `主题`,
      style: OverlayRgb.menu,
      onKeyDown: function (e) {
        let t = Array.from(o.current?.querySelectorAll(`[role="menuitemradio"]`) ?? []);
        if (t.length === 0) return;
        let n = t.indexOf(document.activeElement),
          r = null;
        e.key === `ArrowDown` ? r = (n + 1) % t.length : e.key === `ArrowUp` ? r = (n - 1 + t.length) % t.length : e.key === `Home` ? r = 0 : e.key === `End` && (r = t.length - 1), r !== null && (e.preventDefault(), t[r].focus());
      },
      children: [jsxRuntime.jsx(`div`, {
        role: `presentation`,
        style: OverlayRgb.menu_label,
        children: `主题`
      }), s.map(e => jsxRuntime.jsxs(`button`, {
        type: `button`,
        role: `menuitemradio`,
        "aria-checked": e.selected,
        tabIndex: e.selected ? 0 : -1,
        className: `sessionDae-btn`,
        style: OverlayRgb.menu_item,
        onClick: () => function (e) {
          t(e), r(!1), a.current?.focus();
        }(e.id),
        children: [jsxRuntime.jsx(`span`, {
          "aria-hidden": `true`,
          style: {
            ...OverlayRgb.swatch,
            background: `linear-gradient(135deg, ${e.swatch.base} 50%, ${e.swatch.accent} 50%)`
          }
        }), jsxRuntime.jsx(`span`, {
          style: OverlayRgb.menu_text,
          children: e.label
        }), jsxRuntime.jsx(`span`, {
          style: {
            ...OverlayRgb.check,
            visibility: e.selected ? `visible` : `hidden`
          },
          children: jsxRuntime.jsx(Icon, {
            name: `check`,
            size: 11
          })
        })]
      }, e.id))]
    })]
  });
}

// ── FunctionDeclaration · SettingsFile_
function SettingsFile_(e, t, n) {
  let r = (t || ``).trim();
  if (n?.invalid) {
    let t = [{
        value: r,
        label: ModelSelect_Cx,
        disabled: !0
      }],
      n = new Set();
    for (let r of Helper_235_nl(e || [])) r.id && !n.has(r.id) && (n.add(r.id), t.push({
      value: r.id,
      label: r.display_name || r.id
    }));
    return t;
  }
  let i = [],
    a = new Set();
  for (let t of Helper_235_nl(e || [])) t.id && !a.has(t.id) && (a.add(t.id), i.push({
    value: t.id,
    label: t.display_name || t.id
  }));
  return r && !a.has(r) && i.push({
    value: r,
    label: `${r}(设置文件中的值)`
  }), i;
}

// ── VariableDeclaration · Settings_i5, Settings_a5
var Settings_i5 = `未设置 · 跟随 CLI 默认`,
  Settings_a5 = `已写入 ~/.codex/config.toml`;

// ── FunctionDeclaration · SettingsFile_2
function SettingsFile_2(e, t, n) {
  let r = (t || ``).trim();
  if (n?.invalid) {
    let t = [{
        value: r,
        label: ModelSelect_Cx,
        disabled: !0
      }],
      n = new Set();
    for (let r of Helper_235_nl(e || [])) r.id && !n.has(r.id) && (n.add(r.id), t.push({
      value: r.id,
      label: r.display_name || r.id
    }));
    return t;
  }
  let i = [];
  n?.no_unset || i.push({
    value: ``,
    label: Settings_i5
  });
  let a = new Set();
  for (let t of Helper_235_nl(e || [])) t.id && !a.has(t.id) && (a.add(t.id), i.push({
    value: t.id,
    label: t.display_name || t.id
  }));
  return r && !a.has(r) && i.push({
    value: r,
    label: `${r}(设置文件中的值)`
  }), i;
}

// ── VariableDeclaration · Model_m5, Model_h5, Model_g5
export var Model_m5 = `模型默认`,
  Model_h5 = [`none`, `low`, `medium`, `high`, `xhigh`, `max`],
  Model_g5 = [`low`, `medium`, `high`, `xhigh`, `max`];

// ── FunctionDeclaration · WarningRgbView
function WarningRgbView({
  kind: e,
  title: t,
  path: n,
  note: r,
  on_open: i
}) {
  let a = e === `codex`;
  return jsxRuntime.jsxs(`div`, {
    style: Util_653_u7.card,
    children: [jsxRuntime.jsx(`span`, {
      style: {
        ...Util_653_u7.icon,
        background: a ? `rgba(var(--sessionDae-purple-rgb), 0.12)` : `rgba(var(--sessionDae-warning-rgb), 0.12)`,
        color: a ? DESIGN_TOKENS.purple : DESIGN_TOKENS.warning
      },
      children: jsxRuntime.jsx(Icon, {
        name: `history`,
        size: 16
      })
    }), jsxRuntime.jsxs(`div`, {
      style: Util_653_u7.card_main,
      children: [jsxRuntime.jsx(`div`, {
        style: Util_653_u7.card_title,
        children: t
      }), jsxRuntime.jsx(`div`, {
        style: Util_653_u7.card_path,
        className: `mono`,
        children: n
      }), jsxRuntime.jsx(`div`, {
        style: Util_653_u7.card_note,
        children: r
      })]
    }), jsxRuntime.jsx(`button`, {
      style: Util_653_u7.card_btn,
      className: `sessionDae-btn sessionDae-btn--secondary`,
      onClick: i,
      children: `导入…`
    })]
  });
}

// ── FunctionDeclaration · SessionSettingsView
export function SessionSettingsView({
  in_settings: e = !1
}) {
  let t = useAssistantStore();
  React.useEffect(() => {
    useAssistantStore.getState().LoadSetting();
  }, []);
  let n = t.setting;
  if (n == null) return t.setup_error == null ? jsxRuntime.jsx(`div`, {
    style: Input_a9.muted,
    children: `正在读取智能伙伴设置…`
  }) : jsxRuntime.jsxs(`div`, {
    style: Input_a9.card,
    children: [jsxRuntime.jsx(`div`, {
      style: Input_a9.title,
      children: e ? `智能伙伴` : `这个节点还没有开启智能伙伴`
    }), jsxRuntime.jsx(`div`, {
      style: Input_a9.error,
      children: t.setup_error
    }), jsxRuntime.jsx(`button`, {
      className: `sessionDae-btn sessionDae-btn--primary`,
      style: Input_a9.btn,
      onClick: () => void useAssistantStore.getState().LoadSetting(),
      children: `重试读取`
    })]
  });
  if (!n.supported) return jsxRuntime.jsx(`div`, {
    style: Input_a9.muted,
    children: `这个节点（门户模式）不提供智能伙伴。请在你自己的节点上开启。`
  });
  let r = n.env_forces === `off` || n.long_tasks_forced_off;
  return jsxRuntime.jsxs(`div`, {
    style: Input_a9.card,
    children: [jsxRuntime.jsx(`div`, {
      style: Input_a9.title,
      children: e ? `智能伙伴` : `这个节点还没有开启智能伙伴`
    }), jsxRuntime.jsx(`div`, {
      style: Input_a9.detail,
      children: `智能伙伴是常驻在节点上的个人编码智能伙伴：在网页上交给它事情，它会回复、追问，需要时派出任务去做。默认关闭；开启后需要重启一次服务才生效。`
    }), r ? jsxRuntime.jsxs(`div`, {
      style: {
        ...Input_a9.note,
        borderColor: DESIGN_TOKENS.warning
      },
      children: [`节点的启动参数强制关闭了智能伙伴（`, n.locked.standby ? `SESSIONDAE_STANDBY=0` : ``, n.locked.standby && n.long_tasks_forced_off ? `、` : ``, n.long_tasks_forced_off ? `SESSIONDAE_LONG_TASKS=0` : ``, `），这里的开关不起作用。需要在节点上修改启动配置。`]
    }) : n.env_forces === `on` && n.will_run ? jsxRuntime.jsx(`div`, {
      style: Input_a9.note,
      children: `节点的启动参数已经强制开启了智能伙伴（SESSIONDAE_STANDBY=1），这里不用再设置。`
    }) : jsxRuntime.jsxs(`div`, {
      style: Input_a9.row,
      children: [jsxRuntime.jsxs(`span`, {
        style: Input_a9.status,
        children: [`当前：`, jsxRuntime.jsx(`b`, {
          children: n.running ? `运行中` : `未运行`
        }), `　·　设置：`, jsxRuntime.jsx(`b`, {
          children: n.enabled ? `开启` : `关闭`
        })]
      }), jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn ${n.enabled ? `sessionDae-btn--secondary` : `sessionDae-btn--primary`}`,
        style: Input_a9.btn,
        disabled: t.restarting,
        onClick: () => void t.SetEnabled(!n.enabled),
        children: n.enabled ? `关闭智能伙伴` : `开启智能伙伴`
      })]
    }), n.env_forces === `on` && !n.will_run && !r && jsxRuntime.jsx(`div`, {
      style: Input_a9.note,
      children: `启动参数开启了 standby（SESSIONDAE_STANDBY=1），但智能伙伴还依赖的长程任务（SESSIONDAE_LONG_TASKS）没有打开。点「开启智能伙伴」会把它补上，重启后生效。`
    }), n.failed_to_start && !r && jsxRuntime.jsxs(`div`, {
      style: {
        ...Input_a9.note,
        borderColor: DESIGN_TOKENS.error
      },
      children: [`服务已经按设置重启过，但`, jsxRuntime.jsx(`b`, {
        children: `智能伙伴没有启动成功`
      }), `，再重启也不会变。请在节点的服务日志里找 `, jsxRuntime.jsx(`code`, {
        children: `[server] Standby`
      }), ` 那一行看原因（常见：长程任务没有加载）。`]
    }), n.restart_needed && !r && jsxRuntime.jsxs(`div`, {
      style: {
        ...Input_a9.note,
        borderColor: DESIGN_TOKENS.warning
      },
      children: [jsxRuntime.jsxs(`div`, {
        children: [`设置已保存，`, jsxRuntime.jsx(`b`, {
          children: `重启服务后生效`
        }), `。重启会中断正在运行的会话（会话本身会保留，重启后可以继续）。`]
      }), jsxRuntime.jsx(`button`, {
        className: `sessionDae-btn sessionDae-btn--primary`,
        style: {
          ...Input_a9.btn,
          marginTop: 8
        },
        disabled: t.restarting,
        onClick: () => void t.RestartServer(),
        children: t.restarting ? `正在重启，稍候…` : `立即重启服务`
      })]
    }), t.setup_error != null && jsxRuntime.jsx(`div`, {
      style: Input_a9.error,
      children: t.setup_error
    })]
  });
}

// ── VariableDeclaration · Input_a9, Input_o9, Input_s9
export var Input_a9 = {
    card: {
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 12,
      padding: 14,
      background: DESIGN_TOKENS.surface_tile,
      display: `flex`,
      flexDirection: `column`,
      gap: 8,
      maxWidth: 720
    },
    title: {
      fontSize: 14,
      fontWeight: 650
    },
    detail: {
      fontSize: 12.5,
      color: DESIGN_TOKENS.ink_muted_48,
      lineHeight: 1.6
    },
    muted: {
      fontSize: 12.5,
      color: DESIGN_TOKENS.ink_muted_48
    },
    note: {
      fontSize: 12.5,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 8,
      padding: `8px 10px`,
      background: DESIGN_TOKENS.canvas,
      lineHeight: 1.6
    },
    row: {
      display: `flex`,
      alignItems: `center`,
      gap: 12,
      flexWrap: `wrap`
    },
    status: {
      fontSize: 13
    },
    btn: {
      padding: `6px 12px`,
      fontSize: 13,
      display: `inline-flex`,
      alignItems: `center`,
      gap: 4
    },
    error: {
      fontSize: 12.5,
      color: DESIGN_TOKENS.error
    },
    grid: {
      display: `grid`,
      gridTemplateColumns: `72px 1fr`,
      gap: `8px 10px`,
      alignItems: `center`,
      marginTop: 4
    },
    label: {
      fontSize: 12.5,
      color: DESIGN_TOKENS.ink_muted_48
    },
    input: {
      padding: `6px 8px`,
      fontSize: 13,
      borderRadius: 6,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      background: DESIGN_TOKENS.canvas,
      color: DESIGN_TOKENS.ink,
      minWidth: 0
    }
  },
  Input_o9 = [{
    id: `models`,
    label: `模型`
  }, {
    id: `import`,
    label: `导入会话`
  }, {
    id: `assistant`,
    label: `智能伙伴`
  }, {
    id: `account`,
    label: `账号`
  }],
  Input_s9 = {
    models: function () {
      let models = useModelsStore(e => e.models) || [],
        [saved, setSaved] = React.useState(null),
        [loading, setLoading] = React.useState(!0),
        [loadError, setLoadError] = React.useState(``),
        [mainModel, setMainModel] = React.useState(``),
        [families, setFamilies] = React.useState({
          opus: ``,
          sonnet: ``,
          haiku: ``
        }),
        [efforts, setEfforts] = React.useState({}),
        [codexModel, setCodexModel] = React.useState(``),
        [savingClaude, setSavingClaude] = React.useState(!1),
        [savingCodex, setSavingCodex] = React.useState(!1),
        [msgClaude, setMsgClaude] = React.useState(null),
        [msgCodex, setMsgCodex] = React.useState(null);
      React.useEffect(() => {
        let cancelled = !1;
        return (async () => {
          try {
            let resp = await ApiFetch(`/api/model-settings`),
              body = await resp.json().catch(() => null);
            if (cancelled) return;
            if (resp.ok && body?.ok) {
              let s = NormalizeModelSettingsClient_(body.settings);
              setSaved(s), setMainModel(s.claude.main_model), setFamilies({
                ...s.claude.models
              }), setEfforts({
                ...s.claude.efforts
              }), setCodexModel(s.codex.model);
            } else setLoadError(body?.error || `读取失败 (${resp.status})`);
          } catch (err) {
            cancelled || setLoadError(`读取失败: ${err instanceof Error ? err.message : String(err)}`);
          } finally {
            cancelled || setLoading(!1);
          }
        })(), () => {
          cancelled = !0;
        };
      }, []);
      let claudeDirty = !!saved && (mainModel.trim() !== saved.claude.main_model || ModelSelect_bx.some(f => (families[f] || ``).trim() !== (saved.claude.models[f] || ``)) || !SameEffortMap_(efforts, saved.claude.efforts)),
        codexDirty = !!saved && codexModel.trim() !== saved.codex.model,
        saveClaude = async () => {
          if (savingClaude || !claudeDirty) return;
          setSavingClaude(!0), setMsgClaude(null);
          let sent = {
            claude: {
              main_model: mainModel.trim(),
              models: {
                opus: (families.opus || ``).trim(),
                sonnet: (families.sonnet || ``).trim(),
                haiku: (families.haiku || ``).trim()
              },
              efforts
            }
          };
          try {
            let resp = await ApiFetch(`/api/model-settings`, {
                method: `POST`,
                headers: {
                  "Content-Type": `application/json`
                },
                body: JSON.stringify(sent)
              }),
              body = await resp.json().catch(() => null);
            if (resp.ok && body?.ok) {
              let next = NormalizeModelSettingsClient_(body.settings || {
                ...saved,
                claude: sent.claude
              });
              setSaved(prev => ({
                ...(prev || next),
                claude: next.claude
              })), setMainModel(next.claude.main_model), setFamilies({
                ...next.claude.models
              }), setEfforts({
                ...next.claude.efforts
              }), setMsgClaude({
                ok: !0,
                text: `已保存 Claude Code 模型设置`
              });
            } else setMsgClaude({
              ok: !1,
              text: body?.error || `保存失败 (${resp.status})`
            });
          } catch (err) {
            setMsgClaude({
              ok: !1,
              text: `保存失败: ${err instanceof Error ? err.message : String(err)}`
            });
          } finally {
            setSavingClaude(!1);
          }
        },
        saveCodex = async () => {
          if (savingCodex || !codexDirty) return;
          setSavingCodex(!0), setMsgCodex(null);
          let sent = {
            codex: {
              model: codexModel.trim()
            }
          };
          try {
            let resp = await ApiFetch(`/api/model-settings`, {
                method: `POST`,
                headers: {
                  "Content-Type": `application/json`
                },
                body: JSON.stringify(sent)
              }),
              body = await resp.json().catch(() => null);
            if (resp.ok && body?.ok) {
              let next = NormalizeModelSettingsClient_(body.settings || {
                ...saved,
                codex: sent.codex
              });
              setSaved(prev => ({
                ...(prev || next),
                codex: next.codex
              })), setCodexModel(next.codex.model), setMsgCodex({
                ok: !0,
                text: `已保存 Codex 模型设置`
              });
            } else setMsgCodex({
              ok: !1,
              text: body?.error || `保存失败 (${resp.status})`
            });
          } catch (err) {
            setMsgCodex({
              ok: !1,
              text: `保存失败: ${err instanceof Error ? err.message : String(err)}`
            });
          } finally {
            setSavingCodex(!1);
          }
        },
        changeEffort = (modelId, value) => {
          let id = (modelId || ``).trim();
          if (!id) return;
          setEfforts(prev => {
            let next = {
                ...prev
              },
              v = (value || ``).trim();
            return v ? next[id] = v : delete next[id], next;
          }), setMsgClaude(null);
        },
        claudeDisabled = loading || savingClaude || !!loadError,
        codexDisabled = loading || savingCodex || !!loadError,
        optionsFor = (value, unsetLabel) => ModelOptionList_(models, value, unsetLabel).map(opt => React.createElement(`option`, {
          key: opt.value || `__unset__`,
          value: opt.value
        }, opt.label)),
        fieldRow = (label, select, effort) => React.createElement(`div`, {
          style: Composer_638_K.label
        }, label, React.createElement(`div`, {
          style: Composer_638_K.model_effort_row
        }, select, effort));
      return React.createElement(`div`, {
        style: Composer_638_K.container
      }, React.createElement(`div`, {
        style: Composer_638_K.columns
      }, React.createElement(`div`, {
        style: {
          ...Composer_638_K.title_cell_l,
          ...Composer_638_K.column_title
        }
      }, `Claude Code`), React.createElement(`div`, {
        style: {
          ...Composer_638_K.title_cell_r,
          ...Composer_638_K.column_title
        }
      }, `Codex`), React.createElement(`div`, {
        style: Composer_638_K.header_cell_l
      }, React.createElement(`div`, {
        style: Composer_638_K.hint
      }, `选择 Claude Code 的主模型与派生子代理模型。这些设置只保存在应用内的简单配置中，用于选择模型；不会修改 ~/.claude/settings.json。每行右侧的 effort 是该模型新建会话时实际使用的档位，修改后点击「保存」回写后端。`)), React.createElement(`div`, {
        style: {
          ...Composer_638_K.header_cell_r,
          ...Composer_638_K.hint
        }
      }, `选择 Codex 的主模型。只保存在应用内的简单配置中，用于选择模型；不会修改 ~/.codex/config.toml 或切换 Codex 账号，修改后点击「保存」回写后端。`), React.createElement(`div`, {
        style: Composer_638_K.main_cell_l
      }, fieldRow(`主模型`, React.createElement(`select`, {
        style: Composer_638_K.select,
        value: mainModel,
        disabled: claudeDisabled,
        "aria-label": `Claude 主模型`,
        onChange: e => {
          setMainModel(e.target.value), setMsgClaude(null);
        }
      }, optionsFor(mainModel, `未设置 · 跟随模型列表`)), React.createElement(SessionModel_, {
        models: models,
        model_id: mainModel,
        effort_map: efforts,
        pending: savingClaude,
        disabled: claudeDisabled,
        on_change: changeEffort
      }))), React.createElement(`div`, {
        style: Composer_638_K.main_cell_r
      }, fieldRow(`主模型`, React.createElement(`select`, {
        style: Composer_638_K.select,
        value: codexModel,
        disabled: codexDisabled,
        "aria-label": `Codex 主模型`,
        onChange: e => {
          setCodexModel(e.target.value), setMsgCodex(null);
        }
      }, optionsFor(codexModel, `未设置 · 跟随 Codex 默认`)), React.createElement(`div`, {
        style: Composer_638_K.effort_placeholder
      }))), React.createElement(`div`, {
        style: Composer_638_K.families_cell_l
      }, ...ModelSelect_bx.map(family => React.createElement(`div`, {
        key: family,
        style: Composer_638_K.label
      }, ModelSelect_xx[family], React.createElement(`div`, {
        style: Composer_638_K.model_effort_row
      }, React.createElement(`select`, {
        style: Composer_638_K.select,
        value: families[family],
        disabled: claudeDisabled,
        "aria-label": `${ModelSelect_xx[family]} 模型`,
        onChange: e => {
          setFamilies(prev => ({
            ...prev,
            [family]: e.target.value
          })), setMsgClaude(null);
        }
      }, optionsFor(families[family], `未设置 · 跟随主模型`)), React.createElement(SessionModel_, {
        models: models,
        model_id: families[family],
        effort_map: efforts,
        pending: savingClaude,
        disabled: claudeDisabled,
        on_change: changeEffort
      }))))), React.createElement(`div`, {
        style: {
          ...Composer_638_K.families_cell_r,
          ...Composer_638_K.hint
        }
      }, models.length === 0 ? `模型列表为空（或尚未拉取），仍可保留并保存已选模型。` : `模型设置仅用于选择模型，保存在应用数据目录的 model-settings.json 中。`), React.createElement(`div`, {
        style: {
          ...Composer_638_K.actions_cell_l,
          ...Composer_638_K.actions
        }
      }, React.createElement(`button`, {
        type: `button`,
        style: Composer_638_K.submit_btn,
        className: `sessionDae-btn`,
        disabled: savingClaude || claudeDisabled || !claudeDirty,
        onClick: () => void saveClaude()
      }, savingClaude ? `保存中…` : `保存`)), React.createElement(`div`, {
        style: {
          ...Composer_638_K.actions_cell_r,
          ...Composer_638_K.actions
        }
      }, React.createElement(`button`, {
        type: `button`,
        style: Composer_638_K.submit_btn,
        className: `sessionDae-btn`,
        disabled: savingCodex || codexDisabled || !codexDirty,
        onClick: () => void saveCodex()
      }, savingCodex ? `保存中…` : `保存`)), (() => {
        let shown = msgClaude || (loadError ? {
          ok: !1,
          text: loadError
        } : null);
        return shown ? React.createElement(`div`, {
          role: `status`,
          style: {
            ...Composer_638_K.result_cell_l,
            ...(shown.ok ? Composer_638_K.result_ok : Composer_638_K.result_err)
          }
        }, shown.text) : null;
      })(), msgCodex ? React.createElement(`div`, {
        role: `status`,
        style: {
          ...Composer_638_K.result_cell_r,
          ...(msgCodex.ok ? Composer_638_K.result_ok : Composer_638_K.result_err)
        }
      }, msgCodex.text) : null));
    },
    import: function () {
      let [e, t] = React.useState(null);
      return jsxRuntime.jsxs(`div`, {
        style: Util_653_u7.container,
        children: [jsxRuntime.jsx(`div`, {
          style: Util_653_u7.title,
          children: `导入会话`
        }), jsxRuntime.jsx(`div`, {
          style: Util_653_u7.desc,
          children: `从本机已有的 AI 编程工具里搬入历史会话。原始文件不会被修改；导入后可随时重命名或删除。`
        }), jsxRuntime.jsx(WarningRgbView, {
          kind: `claude-code`,
          title: `Claude Code`,
          path: `~/.claude/projects`,
          note: `可继续对话（原生 resume）`,
          on_open: () => t(`claude-code`)
        }), jsxRuntime.jsx(WarningRgbView, {
          kind: `codex`,
          title: `Codex`,
          path: `~/.codex/sessions`,
          note: `只读回看；可一键转到 sessionDae 继续`,
          on_open: () => t(`codex`)
        }), jsxRuntime.jsx(`div`, {
          style: Util_653_u7.footnote,
          children: `扫描在所选节点本机进行。导入为一次性快照；之后原工具里新增的对话不会同步回来。`
        }), e && jsxRuntime.jsx(Input, {
          initial_source: e,
          on_close: () => t(null)
        })]
      });
    },
    assistant: function () {
      return jsxRuntime.jsxs(`div`, {
        style: {
          display: `flex`,
          flexDirection: `column`,
          gap: 12
        },
        children: [jsxRuntime.jsx(SessionSettingsView, {
          in_settings: !0
        }), jsxRuntime.jsx(`div`, {
          style: Input_a9.muted,
          children: `开启并重启后，在左侧栏的「智能伙伴」里建智能伙伴、交事情。`
        })]
      });
    },
    account: function () {
      let e = useAuthStore(e => e.login),
        t = useAuthStore(e => e.Logout),
        n = useAuthStore(e => e.LoadStatus),
        r = useAuthStore(e => e.local_needs_reapply),
        i = useAuthStore(e => e.ApplyLocalProviderLogin),
        a = useAuthStore(e => e.local_apply_status);
      React.useEffect(() => {
        n();
      }, [n]);
      let o = e.state === `logged-in`,
        s = o && e.mode === `local`,
        c = s ? `本地 provider` : o && (e.user_name || e.user_email) || ``,
        l = s ? e.local_base_url ?? `` : o ? e.user_email : ``;
      return React.createElement(`div`, {
        style: OverlayRgb_d9.container
      }, React.createElement(`div`, {
        style: OverlayRgb_d9.account_card
      }, React.createElement(WithLogin_, {
        login: e,
        size: 48
      }), React.createElement(`div`, {
        style: OverlayRgb_d9.account_info
      }, React.createElement(`div`, {
        style: OverlayRgb_d9.account_name
      }, c), React.createElement(`div`, {
        style: OverlayRgb_d9.account_email
      }, l))), s && r && React.createElement(`div`, {
        style: OverlayRgb_d9.reapply_box
      }, [React.createElement(`div`, {
        style: OverlayRgb_d9.reapply_hint
      }, `本地配置已失效`), React.createElement(`button`, {
        style: OverlayRgb_d9.reapply_btn,
        className: `sessionDae-btn`,
        disabled: a === `applying`,
        onClick: () => void i()
      }, `重新应用`)]), React.createElement(`div`, {
        style: OverlayRgb_d9.actions
      }, React.createElement(`button`, {
        style: OverlayRgb_d9.logout_btn,
        className: `sessionDae-btn`,
        onClick: () => void t()
      }, `退出登录`)));
    }
  };
