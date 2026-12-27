// sessionDae/cli/src/ui/claude-tui.mjs
//
// 浅黄色皮卡丘主题 TUI 视觉层（零依赖 ANSI，布局沿用 Claude Code 风格）：
//   - 主色为浅黄色 rgb(255,228,102) / 高光 rgb(255,246,196)；
//   - 吉祥物为参考 image.png 的半块像素画皮卡丘（21x20 像素格：黄身、红脸颊、深色轮廓）；
//   - 保留提示符 ❯、工具调用 ● / 结果 ⎿、spinner 帧与提示语。
// 仅负责颜色/字形/文本片段，交互状态与布局在 interactive.mjs。

const COLOR_ENABLED = (() => {
  if (process.env.FORCE_COLOR === "0") return false;
  if (process.env.FORCE_COLOR === "1" || process.env.FORCE_COLOR === "true") return true;
  if (process.env.NO_COLOR) return false;
  return true;
})();

const fg = (r, g, b) => `\x1b[38;2;${r};${g};${b}m`;
const bg = (r, g, b) => `\x1b[48;2;${r};${g};${b}m`;

export const TUI_COLORS = Object.freeze({
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  italic: "\x1b[3m",
  underline: "\x1b[4m",
  default_fg: "\x1b[39m",
  // 浅黄色皮卡丘欢迎头部专用色（仅吉祥物与欢迎标题使用）
  pikachu: fg(255, 228, 102),         // #FFE466 浅黄
  pikachuShimmer: fg(255, 246, 196),  // #FFF6C4 更浅的高光黄
  pikachuSoft: fg(234, 210, 134),     // #EAD286 柔和浅黄（欢迎头部次要文字）
  // 正常对话区域：沿用之前的浅灰色 / Claude 深色主题
  claude: fg(215, 119, 87),
  claudeShimmer: fg(235, 159, 127),
  permission: fg(177, 185, 249),
  permissionShimmer: fg(207, 215, 255),
  planMode: fg(72, 150, 140),
  autoAccept: fg(175, 135, 255),
  border: fg(136, 136, 136),
  inactive: fg(153, 153, 153),
  subtle: fg(130, 130, 130),
  success: fg(78, 186, 101),
  error: fg(255, 107, 128),
  warning: fg(255, 193, 7),
  userBg: bg(55, 55, 55),             // 用户消息灰底
  userBgOff: "\x1b[49m",
  userFg: "\x1b[39m",                 // 默认前景色（浅色/白色文字）
});

export const GLYPHS = Object.freeze({
  // 像素皮卡丘：参考 image.png 的 21 列 x 20 行像素格（按半块字符渲染为 10 行）
  // # 深色轮廓 / + 灰色轮廓高光 / Y 浅黄身体 / y 暗黄阴影 / e 棕色 / W 白眼
  // R 红脸颊 / s,b,t 棕色系细节 / . 透明
  pikachu_pixels: Object.freeze([
    "......##.............",
    ".....#+#.........##..",
    ".....#+#........#Yy#.",
    "....#yy#....####Yyyy#",
    "....#ye#..##+++Yyyyy#",
    "...##y#..#YY++yyyyy#.",
    "..#yYYY##YYY+yyyyy#..",
    ".#YYYYYYeYY+yyyyy#...",
    ".#YYYYyYYYe##yyy#....",
    "#YYYYyW#YYY#.#yyy#...",
    "#YeYYY#+YYYY#.#yy#...",
    ".#YYYYYRRYYYY#yy#....",
    "#s+yYYYRRYYYb+t#.....",
    ".###yyYY+YYYYY+t#....",
    "....#yy+YY+YYb+#.....",
    "....#yyY++YYYY#......",
    ".....#yyYYYYY+#......",
    "......###YYYY#.......",
    ".........##Y#........",
    "..........##.........",
  ]),
  pikachu_width: 21,
  bullet: process.platform === "darwin" ? "⏺" : "●",
  pointer: "❯",
  branch: "⎿",
  spinner_frames: ["·", "✢", "✳", "✶", "✻", "✽"],
  // 复制自 Claude Code constants/spinnerVerbs.ts 的一部分（统一小写显示）
  spinner_verbs: [
    "Thinking",
    "Pondering",
    "Brewing",
    "Crafting",
    "Computing",
    "Channeling",
    "Cooking",
    "Hatching",
    "Mulling",
    "Noodling",
    "Percolating",
    "Synthesizing",
    "Vibing",
    "Working",
  ],
});

// 颜色取自参考图 image.png 的调色板（RGB 分号形式）
const PIXEL_PALETTE = Object.freeze({
  "#": "49;49;49",    // 深色轮廓
  "+": "82;83;82",    // 灰色轮廓/高光
  Y: "247;214;49",    // 皮卡丘黄
  y: "195;163;41",    // 暗黄阴影
  e: "158;134;65",    // 棕色细节
  W: "255;255;255",   // 白眼白
  R: "247;102;80",    // 红脸颊
  s: "185;145;34",
  b: "183;118;41",
  t: "162;107;50",
});

export function Paint_(text, ...codes) {
  const s = String(text ?? "");
  if (!COLOR_ENABLED) return s;
  const open = codes.filter(Boolean).join("");
  if (!open) return s;
  return `${open}${s}\x1b[0m`;
}

export const Bold_ = (t) => Paint_(t, TUI_COLORS.bold);
export const Dim_ = (t) => Paint_(t, TUI_COLORS.dim);
export const Italic_ = (t) => Paint_(t, TUI_COLORS.italic);
export const Pikachu_ = (t) => Paint_(t, TUI_COLORS.pikachu);
export const PikachuBold_ = (t) => Paint_(t, TUI_COLORS.bold, TUI_COLORS.pikachu);
export const PikachuShimmer_ = (t) => Paint_(t, TUI_COLORS.pikachuShimmer);
export const PikachuSoft_ = (t) => Paint_(t, TUI_COLORS.pikachuSoft);
export const Claude_ = (t) => Paint_(t, TUI_COLORS.claude);
export const ClaudeBold_ = (t) => Paint_(t, TUI_COLORS.bold, TUI_COLORS.claude);
export const ClaudeShimmer_ = (t) => Paint_(t, TUI_COLORS.claudeShimmer);
export const Permission_ = (t) => Paint_(t, TUI_COLORS.permission);
export const Border_ = (t) => Paint_(t, TUI_COLORS.border);
export const Inactive_ = (t) => Paint_(t, TUI_COLORS.inactive);
export const Subtle_ = (t) => Paint_(t, TUI_COLORS.subtle);
export const Success_ = (t) => Paint_(t, TUI_COLORS.success);
export const Error_ = (t) => Paint_(t, TUI_COLORS.error);
export const Warning_ = (t) => Paint_(t, TUI_COLORS.warning);

export function StripAnsi_(text) {
  return String(text ?? "")
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[@-_]/g, "");
}

export function ModeFgColor_(mode) {
  if (mode === "plan") return TUI_COLORS.planMode;
  if (mode === "acceptEdits") return TUI_COLORS.autoAccept;
  if (mode === "bypassPermissions" || mode === "dontAsk") return TUI_COLORS.error;
  return TUI_COLORS.default_fg;
}

/** 将 21x20 像素皮卡丘按上下两行合成半块字符（▀ / ▄ / █）输出为 10 行。 */
export function BuildPikachuLines_() {
  const pixels = GLYPHS.pikachu_pixels;
  const width = GLYPHS.pikachu_width;
  const lines = [];
  for (let y = 0; y < pixels.length; y += 2) {
    const top = pixels[y] || ".".repeat(width);
    const bottom = pixels[y + 1] || ".".repeat(width);
    let line = "";
    for (let x = 0; x < width; x++) {
      const tc = PIXEL_PALETTE[top[x]];
      const bc = PIXEL_PALETTE[bottom[x]];
      if (!tc && !bc) {
        line += " ";
      } else if (!COLOR_ENABLED) {
        line += tc && bc ? "█" : tc ? "▀" : "▄";
      } else if (tc && bc) {
        line += `\x1b[38;2;${tc}m\x1b[48;2;${bc}m▀\x1b[0m`;
      } else if (tc) {
        line += `\x1b[38;2;${tc}m▀\x1b[0m`;
      } else {
        line += `\x1b[38;2;${bc}m▄\x1b[0m`;
      }
    }
    lines.push(line);
  }
  return lines;
}

export function PickSpinnerVerb_(seed = Date.now()) {
  const list = GLYPHS.spinner_verbs;
  const n = Math.abs(Math.floor(Number(seed) || 0)) % list.length;
  return list[n];
}

// 淡黄色渐变 shimmer（思考中）配色：基色 pikachuSoft → 高光 pikachuShimmer
const SHIMMER_BASE_RGB = Object.freeze([234, 210, 134]);      // #EAD286
const SHIMMER_HIGHLIGHT_RGB = Object.freeze([255, 246, 196]); // #FFF6C4

/** 两个 RGB 三元组按 t(0..1) 线性插值（夹紧越界）。 */
export function InterpolateRgb_(a, b, t) {
  const k = Math.max(0, Math.min(1, Number.isFinite(Number(t)) ? Number(t) : 0));
  const ch = (i) => Math.round(a[i] + ((b[i] - a[i]) * k));
  return [ch(0), ch(1), ch(2)];
}

/**
 * Claude Code 式扫光位置：周期 = 文本长度 + 20，每 50ms 步进一列，起点 -10
 * （两端各 10 列在屏幕外形成停顿）。
 */
export function GlimmerIndex_(length, elapsed_ms) {
  const len = Math.max(1, Number(length) || 1);
  const cycle = len + 20;
  const step = Math.floor(Math.max(0, Number(elapsed_ms) || 0) / 50);
  return (step % cycle) - 10;
}

/**
 * 以 glimmer_index 为中心、半径 2 列的淡黄色渐变（基色 → 高光线性插值）；
 * 无颜色环境或空文本返回纯文本。按字符（码点）计列，合并相邻同色段。
 */
export function Shimmer_(text, glimmer_index, opts = {}) {
  const s = String(text ?? "");
  if (!s || !COLOR_ENABLED) return s;
  const base = opts.base || SHIMMER_BASE_RGB;
  const highlight = opts.highlight || SHIMMER_HIGHLIGHT_RGB;
  const radius = Number.isFinite(Number(opts.radius)) ? Number(opts.radius) : 2;
  const chars = Array.from(s);
  const center = Number(glimmer_index);
  let out = "";
  let last_code = "";
  for (let i = 0; i < chars.length; i++) {
    const dist = Math.abs(i - center);
    const t = radius <= 0 || dist >= radius ? 0 : 1 - dist / radius;
    const [r, g, b] = InterpolateRgb_(base, highlight, t);
    const code = `\x1b[38;2;${r};${g};${b}m`;
    if (code !== last_code) { out += code; last_code = code; }
    out += chars[i];
  }
  return out + TUI_COLORS.reset;
}

function TruncatePlain_(text, max_width) {
  const chars = Array.from(String(text ?? ""));
  if (!Number.isFinite(max_width) || max_width <= 0 || chars.length <= max_width) return String(text ?? "");
  if (max_width <= 1) return "…".slice(0, max_width);
  return chars.slice(0, max_width - 1).join("") + "…";
}

/** 生成欢迎头部：像素皮卡丘 + 浅黄色标题/模型/目录（正常对话区域仍为浅灰色）。 */
export function BuildWelcomeLines_({ title = "sessionDae CLI", version = "", model = "", effort = "", cwd = "", max_info_width = 60 } = {}) {
  const logo = BuildPikachuLines_();
  const info = [];
  info.push(`${PikachuBold_(TruncatePlain_(title, max_info_width))}${version ? PikachuSoft_(` v${version}`) : ""}`);
  const model_line = TruncatePlain_([model, effort ? `effort ${effort}` : ""].filter(Boolean).join(" · "), max_info_width);
  if (model_line) info.push(PikachuSoft_(model_line));
  if (cwd) info.push(PikachuSoft_(TruncatePlain_(cwd, max_info_width)));
  const logo_w = GLYPHS.pikachu_width;
  const gap = "  ";
  const rows = Math.max(logo.length, info.length);
  const offset = Math.max(0, Math.floor((logo.length - info.length) / 2));
  const out = [];
  for (let i = 0; i < rows; i++) {
    const left = logo[i] || " ".repeat(logo_w);
    const right = info[i - offset] || "";
    out.push(right ? `${left}${gap}${right}` : left);
  }
  return out;
}

export const _Internal = { COLOR_ENABLED, fg, PIXEL_PALETTE };
