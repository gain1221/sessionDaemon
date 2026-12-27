// sessionDae/client/src/modules/shared/tokens.ts
// 设计令牌（DESIGN_TOKENS）：把令牌名映射成 CSS 变量引用 var(--sessionDae-*)。
// 无任何模块依赖（叶子模块），保证在任意循环初始化顺序下都先于使用方求值（不会被共享模块的循环导入拖成 undefined）。

function KebabCase_(e) {
  return String(e).replace(/_/g, `-`).replace(/([a-z0-9])([A-Z])/g, `$1-$2`).toLowerCase();
}

function Helper_367_lg(e) {
  return `var(--sessionDae-${KebabCase_(e)})`;
}

export var DESIGN_TOKENS = {
    primary: Helper_367_lg(`primary`),
    primary_focus: Helper_367_lg(`primary_focus`),
    primary_on_dark: Helper_367_lg(`primary_on_dark`),
    ink: Helper_367_lg(`ink`),
    ink_muted_48: Helper_367_lg(`ink_muted_48`),
    hairline: Helper_367_lg(`hairline`),
    divider_soft: Helper_367_lg(`divider_soft`),
    canvas: Helper_367_lg(`canvas`),
    canvas_parchment: Helper_367_lg(`canvas_parchment`),
    surface_pearl: Helper_367_lg(`surface_pearl`),
    surface_tile: Helper_367_lg(`surface_tile`),
    surface_black: Helper_367_lg(`surface_black`),
    surface_chip: Helper_367_lg(`surface_chip`),
    tint: Helper_367_lg(`tint`),
    tint_border: Helper_367_lg(`tint_border`),
    tool_bg: Helper_367_lg(`tool_bg`),
    on_primary: Helper_367_lg(`on_primary`),
    on_dark: Helper_367_lg(`on_dark`),
    companion_gold: Helper_367_lg(`companion_gold`),
    companion_bubble: Helper_367_lg(`companion_bubble`),
    success: Helper_367_lg(`success`),
    warning: Helper_367_lg(`warning`),
    error: Helper_367_lg(`error`),
    purple: Helper_367_lg(`purple`),
    faint: Helper_367_lg(`faint`),
    info: Helper_367_lg(`info`),
    idle: Helper_367_lg(`idle`),
    led_success: Helper_367_lg(`led_success`),
    led_warning: Helper_367_lg(`led_warning`),
    led_idle: Helper_367_lg(`led_idle`),
    led_info: Helper_367_lg(`led_info`),
    avatar_ring: Helper_367_lg(`avatar_ring`),
    badge_border: Helper_367_lg(`badge_border`),
    badge_icon: Helper_367_lg(`badge_icon`),
    scrim: Helper_367_lg(`scrim`),
    overlay: Helper_367_lg(`overlay`)
  };
