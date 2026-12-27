// sessionDae/client/src/modules/shared/part-5.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：shared — 通用工具：排序/搜索/路径/格式化/剪贴板等纯函数与小组件。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import { DESIGN_TOKENS } from "./tokens.ts";

// ── VariableDeclaration · PrimaryRgb3
export var PrimaryRgb3 = {
  card: {
    border: `1px solid ${DESIGN_TOKENS.hairline}`,
    borderRadius: 10,
    overflow: `hidden`
  },
  head: {
    width: `100%`,
    display: `flex`,
    alignItems: `center`,
    gap: 10,
    padding: `10px 12px`,
    background: DESIGN_TOKENS.surface_tile,
    border: `none`,
    color: DESIGN_TOKENS.ink,
    cursor: `pointer`,
    textAlign: `left`
  },
  title: {
    fontSize: 12.5,
    fontWeight: 600,
    flex: `none`
  },
  summary: {
    fontSize: 11.5,
    color: DESIGN_TOKENS.faint,
    flex: 1,
    minWidth: 0,
    whiteSpace: `nowrap`,
    overflow: `hidden`,
    textOverflow: `ellipsis`,
    fontVariantNumeric: `tabular-nums`
  },
  body: {
    padding: 12,
    display: `flex`,
    flexDirection: `column`,
    gap: 12,
    borderTop: `1px solid ${DESIGN_TOKENS.hairline}`
  },
  label: {
    display: `block`,
    color: DESIGN_TOKENS.ink_muted_48,
    fontSize: 12,
    fontWeight: 600,
    marginBottom: 6
  },
  select: {
    width: `100%`,
    height: 34,
    padding: `0 9px`,
    background: DESIGN_TOKENS.canvas_parchment,
    border: `1px solid ${DESIGN_TOKENS.hairline}`,
    borderRadius: 7,
    color: DESIGN_TOKENS.ink,
    fontSize: 12.5,
    outline: `none`
  },
  select_mobile: {
    fontSize: 16
  },
  backend_row: {
    display: `flex`,
    gap: 8
  },
  backend_btn: {
    flex: 1,
    padding: `8px 0`,
    borderRadius: 8,
    border: `1px solid ${DESIGN_TOKENS.hairline}`,
    background: DESIGN_TOKENS.canvas_parchment,
    color: DESIGN_TOKENS.ink,
    fontSize: 13,
    cursor: `pointer`,
    fontWeight: 400
  },
  backend_active: {
    border: `1px solid ${DESIGN_TOKENS.primary}`,
    background: `rgba(var(--sessionDae-primary-rgb), 0.08)`,
    color: DESIGN_TOKENS.primary,
    fontWeight: 600
  },
  backend_disabled: {
    opacity: .5,
    cursor: `not-allowed`
  },
  hint: {
    display: `block`,
    color: DESIGN_TOKENS.ink_muted_48,
    fontSize: 11,
    marginTop: 4
  },
  warning_text: {
    display: `block`,
    color: DESIGN_TOKENS.warning,
    fontSize: 11,
    marginTop: 4
  },
  error_text: {
    color: DESIGN_TOKENS.error,
    fontSize: 12,
    marginTop: 4
  },
  checkbox_label: {
    display: `flex`,
    alignItems: `center`,
    gap: 8,
    cursor: `pointer`,
    fontSize: 13,
    color: DESIGN_TOKENS.ink
  },
  agent_error: {
    color: DESIGN_TOKENS.error,
    fontSize: 12,
    padding: `6px 10px`,
    background: `rgba(var(--sessionDae-error-rgb), 0.06)`,
    borderRadius: 8
  },
  data_path: {
    color: DESIGN_TOKENS.ink_muted_48,
    fontSize: 10,
    wordBreak: `break-all`
  }
};

// ── VariableDeclaration · ErrorRgb_eZ, ErrorRgb_tZ
export var ErrorRgb_eZ = {
    form: {
      display: `flex`,
      flexDirection: `column`,
      flex: 1,
      minHeight: 0
    },
    body: {
      padding: `16px 18px`,
      overflowY: `auto`,
      minHeight: 0
    },
    body_stack: {
      display: `flex`,
      flexDirection: `column`,
      gap: 16,
      flex: `none`
    },
    divider: {
      height: 1,
      background: DESIGN_TOKENS.hairline
    },
    label: {
      display: `block`,
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 12,
      fontWeight: 600,
      marginBottom: 6
    },
    input: {
      width: `100%`,
      height: 36,
      padding: `0 11px`,
      background: DESIGN_TOKENS.canvas_parchment,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 7,
      color: DESIGN_TOKENS.ink,
      fontSize: 13,
      fontFamily: `'SF Mono', ui-monospace, monospace`,
      outline: `none`
    },
    hint: {
      display: `block`,
      color: DESIGN_TOKENS.faint,
      fontSize: 11,
      marginTop: 6,
      lineHeight: 1.5
    },
    warning_text: {
      color: DESIGN_TOKENS.warning,
      fontSize: 11
    },
    error_text: {
      color: DESIGN_TOKENS.error,
      fontSize: 11
    },
    error_box: {
      color: DESIGN_TOKENS.error,
      fontSize: 13,
      padding: `6px 10px`,
      background: `rgba(var(--sessionDae-error-rgb), 0.06)`,
      borderRadius: 8
    },
    footer: {
      padding: `13px 18px`,
      borderTop: `1px solid ${DESIGN_TOKENS.hairline}`,
      display: `flex`,
      alignItems: `center`,
      gap: 8,
      background: DESIGN_TOKENS.surface_pearl,
      flex: `none`
    },
    footer_hint: {
      flex: 1,
      minWidth: 0,
      fontSize: 11,
      color: DESIGN_TOKENS.faint
    },
    cancel_btn: {
      height: 34,
      padding: `0 14px`,
      fontSize: 13,
      fontWeight: 550
    },
    submit_btn: {
      height: 34,
      padding: `0 16px`,
      fontSize: 13,
      fontWeight: 600,
      borderRadius: 7
    }
  },
  ErrorRgb_tZ = {
    body: {
      padding: 12
    },
    body_stack: {
      gap: 12
    },
    input: {
      fontSize: 16
    },
    button: {
      minHeight: 44
    }
  };

// ── VariableDeclaration · OverlayRgb4
export var OverlayRgb4 = {
  overlay: {
    position: `fixed`,
    inset: 0,
    background: `rgba(var(--sessionDae-overlay-rgb), 0.4)`,
    display: `flex`,
    alignItems: `center`,
    justifyContent: `center`,
    zIndex: 100
  },
  dialog: {
    background: DESIGN_TOKENS.surface_pearl,
    border: `none`,
    borderRadius: 14,
    width: 540,
    maxWidth: `90vw`,
    maxHeight: `85vh`,
    display: `flex`,
    flexDirection: `column`,
    overflow: `hidden`,
    boxShadow: `0 4px 24px rgba(var(--sessionDae-overlay-rgb), 0.12)`
  },
  dialog_header: {
    padding: `15px 18px 13px`,
    display: `flex`,
    justifyContent: `space-between`,
    alignItems: `flex-start`,
    gap: 12,
    color: DESIGN_TOKENS.ink,
    borderBottom: `1px solid ${DESIGN_TOKENS.hairline}`,
    flex: `none`
  },
  title_block: {
    display: `flex`,
    flexDirection: `column`,
    gap: 3,
    minWidth: 0
  },
  title: {
    fontSize: 16,
    fontWeight: 650,
    letterSpacing: `-0.01em`
  },
  subtitle: {
    fontSize: 12,
    color: DESIGN_TOKENS.ink_muted_48,
    lineHeight: 1.4
  },
  close_btn: {
    width: 28,
    height: 28,
    display: `inline-grid`,
    placeItems: `center`,
    padding: 0,
    background: `transparent`,
    border: `none`,
    borderRadius: 7,
    color: DESIGN_TOKENS.ink_muted_48,
    cursor: `pointer`
  }
};

// ── FunctionDeclaration · Helper_1299_aZ
export function Helper_1299_aZ(e) {
  let t = Date.now() - e,
    n = Math.floor(t / 6e4);
  if (n < 1) return `just now`;
  if (n < 60) return `${n}m ago`;
  let r = Math.floor(n / 60);
  if (r < 24) return `${r}h ago`;
  let i = Math.floor(r / 24);
  return i < 30 ? `${i}d ago` : `${Math.floor(i / 30)}mo ago`;
}

// ── VariableDeclaration · ScrimRgb
export var ScrimRgb = {
  chip: {
    display: `inline-flex`,
    alignItems: `center`,
    gap: 6,
    padding: `1px 8px`,
    fontSize: 11,
    lineHeight: `16px`,
    color: DESIGN_TOKENS.ink_muted_48,
    background: `rgba(var(--sessionDae-scrim-rgb), 0.06)`,
    borderRadius: 9999,
    whiteSpace: `nowrap`,
    maxWidth: 240,
    flexShrink: 0
  },
  label: {
    overflow: `hidden`,
    textOverflow: `ellipsis`,
    minWidth: 0
  },
  short_id: {
    opacity: .55,
    fontFamily: `'SF Mono', ui-monospace, monospace`,
    fontSize: 10.5
  }
};

// ── VariableDeclaration · ErrorRgb
export var ErrorRgb = {
  banner: {
    display: `flex`,
    alignItems: `center`,
    justifyContent: `center`,
    gap: 12,
    padding: `8px 16px`,
    background: `rgba(var(--sessionDae-error-rgb), 0.06)`,
    borderBottom: `1px solid rgba(var(--sessionDae-error-rgb), 0.15)`,
    color: DESIGN_TOKENS.error,
    fontSize: 13,
    flexShrink: 0
  }
};

// ── FunctionDeclaration · Helper_1311_bZ
export function Helper_1311_bZ() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

// ── FunctionDeclaration · Helper_1314_CZ
export function Helper_1314_CZ(e) {
  return e.filter(e => !e.is_self).length === 0;
}

// ── VariableDeclaration · Util_1316_TZ
export var Util_1316_TZ = 3e3;

// ── VariableDeclaration · Util_1318_eQ
export var Util_1318_eQ = {
  wrap: {
    flex: 1,
    display: `flex`,
    alignItems: `center`,
    justifyContent: `center`,
    padding: 24
  },
  card: {
    display: `flex`,
    flexDirection: `column`,
    alignItems: `center`,
    gap: 10,
    maxWidth: 520,
    padding: 28,
    background: DESIGN_TOKENS.surface_pearl,
    border: `1px solid ${DESIGN_TOKENS.hairline}`,
    borderRadius: 16,
    textAlign: `center`
  },
  icon: {
    fontSize: 32,
    lineHeight: `32px`,
    color: DESIGN_TOKENS.primary
  },
  title: {
    fontSize: 17,
    fontWeight: 600,
    color: DESIGN_TOKENS.ink
  },
  subtitle: {
    fontSize: 13,
    lineHeight: `20px`,
    color: DESIGN_TOKENS.ink_muted_48
  },
  doc_link: {
    fontSize: 13,
    color: DESIGN_TOKENS.primary,
    textDecoration: `none`
  },
  error_hint: {
    fontSize: 12,
    color: DESIGN_TOKENS.error
  },
  refresh_btn: {
    marginTop: 6,
    minHeight: 44,
    minWidth: 200,
    padding: `0 22px`,
    background: DESIGN_TOKENS.primary,
    color: DESIGN_TOKENS.on_primary,
    border: `none`,
    borderRadius: 9999,
    fontSize: 14,
    fontWeight: 600,
    cursor: `pointer`
  },
  refresh_btn_disabled: {
    opacity: .6,
    cursor: `default`
  }
};

// ── VariableDeclaration · OverlayRgb_CQ, OverlayRgb_wQ
export var OverlayRgb_CQ = `70vh`,
  OverlayRgb_wQ = {
    mask: {
      position: `fixed`,
      inset: 0,
      background: `rgba(var(--sessionDae-overlay-rgb), 0.4)`,
      zIndex: 100
    },
    panel: {
      position: `fixed`,
      left: 0,
      right: 0,
      bottom: 0,
      background: DESIGN_TOKENS.surface_pearl,
      borderRadius: `14px 14px 0 0`,
      maxHeight: OverlayRgb_CQ,
      display: `flex`,
      flexDirection: `column`,
      transition: `transform 240ms ease-out`,
      zIndex: 100
    },
    head: {
      display: `flex`,
      alignItems: `center`,
      justifyContent: `space-between`,
      gap: 8,
      padding: `4px 8px 4px 12px`,
      flexShrink: 0
    },
    title: {
      fontSize: 15,
      fontWeight: 600,
      minWidth: 0,
      overflow: `hidden`,
      textOverflow: `ellipsis`,
      whiteSpace: `nowrap`
    },
    close_button: {
      minHeight: 44,
      minWidth: 44,
      display: `flex`,
      alignItems: `center`,
      justifyContent: `center`,
      border: `none`,
      background: `transparent`,
      fontSize: 18,
      lineHeight: 1,
      color: DESIGN_TOKENS.ink,
      cursor: `pointer`,
      flexShrink: 0
    },
    content: {
      overflowY: `auto`,
      padding: `0 12px 12px`
    }
  };

// ── VariableDeclaration · Util_1341_t
export var Util_1341_t = {
  root: {
    display: `flex`,
    flexDirection: `row`,
    alignItems: `center`,
    gap: 6,
    minHeight: 24,
    padding: `2px 12px`,
    background: DESIGN_TOKENS.surface_pearl,
    borderBottom: `1px solid ${DESIGN_TOKENS.hairline}`,
    flexShrink: 0
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: `50%`,
    flexShrink: 0
  },
  model: {
    fontSize: 12,
    color: DESIGN_TOKENS.ink_muted_48,
    minWidth: 0,
    overflow: `hidden`,
    textOverflow: `ellipsis`,
    whiteSpace: `nowrap`
  },
  ctx: {
    fontSize: 12,
    color: DESIGN_TOKENS.ink_muted_48,
    marginLeft: `auto`,
    flexShrink: 0
  }
};

// ── VariableDeclaration · Util_1343_r
export var Util_1343_r = [];

// ── VariableDeclaration · OverlayRgb5
export var OverlayRgb5 = {
  page: {
    position: `fixed`,
    inset: 0,
    background: DESIGN_TOKENS.canvas_parchment,
    display: `flex`,
    alignItems: `center`,
    justifyContent: `center`,
    padding: 16
  },
  card: {
    background: DESIGN_TOKENS.surface_pearl,
    borderRadius: 14,
    boxShadow: `0 4px 24px rgba(var(--sessionDae-overlay-rgb), 0.12)`,
    width: 460,
    maxWidth: `100%`,
    padding: 24,
    display: `flex`,
    flexDirection: `column`,
    gap: 14
  },
  title: {
    fontSize: 18,
    fontWeight: 600,
    color: DESIGN_TOKENS.ink
  },
  subtitle: {
    color: DESIGN_TOKENS.ink_muted_48,
    fontSize: 13,
    lineHeight: 1.6
  },
  hint_box: {
    display: `flex`,
    flexDirection: `column`,
    gap: 8,
    padding: 12,
    border: `1px solid ${DESIGN_TOKENS.hairline}`,
    borderRadius: 8
  },
  label: {
    color: DESIGN_TOKENS.ink,
    fontSize: 13,
    fontWeight: 600
  },
  hint: {
    color: DESIGN_TOKENS.ink_muted_48,
    fontSize: 12,
    lineHeight: 1.6
  },
  iframe: {
    width: `100%`,
    height: 520,
    border: `1px solid ${DESIGN_TOKENS.hairline}`,
    borderRadius: 8,
    background: DESIGN_TOKENS.canvas_parchment
  },
  row: {
    display: `flex`,
    gap: 8,
    flexWrap: `wrap`
  },
  secondary_btn: {
    minHeight: 44,
    padding: `10px 18px`,
    background: DESIGN_TOKENS.canvas_parchment,
    border: `1px solid ${DESIGN_TOKENS.hairline}`,
    borderRadius: 9999,
    color: DESIGN_TOKENS.ink,
    fontSize: 14,
    cursor: `pointer`
  },
  footer: {
    color: DESIGN_TOKENS.ink_muted_48,
    fontSize: 11,
    lineHeight: 1.6
  }
};

// ── VariableDeclaration · OverlayRgb_v, OverlayRgb_y
export var OverlayRgb_v = {
    container: {
      position: `fixed`,
      top: 16,
      right: 16,
      zIndex: 1e4,
      display: `flex`,
      flexDirection: `column`,
      gap: 8,
      maxWidth: 420
    },
    card: {
      display: `flex`,
      alignItems: `center`,
      gap: 8,
      padding: `10px 12px`,
      background: DESIGN_TOKENS.surface_pearl,
      color: DESIGN_TOKENS.ink,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 8,
      boxShadow: `0 4px 16px rgba(var(--sessionDae-overlay-rgb), 0.3)`,
      fontSize: 13
    },
    icon: {
      fontSize: 16,
      fontWeight: 600
    },
    message: {
      flex: 1,
      lineHeight: 1.4
    },
    link: {
      color: DESIGN_TOKENS.primary,
      textDecoration: `none`,
      fontSize: 13
    },
    retry_btn: {
      padding: `4px 10px`,
      background: `transparent`,
      border: `1px solid ${DESIGN_TOKENS.hairline}`,
      borderRadius: 6,
      color: DESIGN_TOKENS.primary,
      fontSize: 12,
      cursor: `pointer`
    },
    close_btn: {
      width: 22,
      height: 22,
      padding: 0,
      background: `transparent`,
      border: `none`,
      color: DESIGN_TOKENS.ink_muted_48,
      fontSize: 18,
      cursor: `pointer`,
      lineHeight: 1
    }
  },
  OverlayRgb_y = [1e3, 3e3, 1e4];

// ── FunctionDeclaration · Helper_1356_b
export function Helper_1356_b(e) {
  let t = 0;
  for (let n = 0; n <= e; n++) t += OverlayRgb_y[Math.min(n, OverlayRgb_y.length - 1)];
  return t;
}

// ── VariableDeclaration · Util_1357_x, Util_1357_S
export var Util_1357_x = null,
  Util_1357_S = null;

// ── 跨模块可变绑定的 setter（ESM 导出是实时绑定：其它模块通过 setter 赋值，读取导入的绑定即可看到新值）。
export function Set_Util_1357_x(value) { Util_1357_x = value; return value; }
export function Set_Util_1357_S(value) { Util_1357_S = value; return value; }
