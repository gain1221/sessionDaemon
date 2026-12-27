// sessionDae/cli/__tests__/claude-tui.test.mjs
// 浅黄色皮卡丘主题 TUI 视觉层：像素吉祥物、半块字符渲染与欢迎头部。

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BuildPikachuLines_,
  BuildWelcomeLines_,
  StripAnsi_,
  TUI_COLORS,
  GLYPHS,
  InterpolateRgb_,
  GlimmerIndex_,
  Shimmer_,
} from "../src/ui/claude-tui.mjs";

function VisualWidth_(text) {
  let w = 0;
  for (const ch of Array.from(String(text || ""))) {
    const cp = ch.codePointAt(0);
    if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0xfe00 && cp <= 0xfe0f)) continue;
    if ((cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1faff) || (cp >= 0x20000 && cp <= 0x3fffd)) {
      w += 2;
    } else {
      w += 1;
    }
  }
  return w;
}

test("像素皮卡丘：参考图的 21x20 像素格渲染为 10 行半块字符，颜色取自参考图调色板", () => {
  assert.equal(GLYPHS.pikachu_pixels.length, 20);
  assert.ok(GLYPHS.pikachu_pixels.every((row) => row.length === 21));
  const lines = BuildPikachuLines_();
  assert.equal(lines.length, 10);
  for (const line of lines) {
    assert.equal(VisualWidth_(StripAnsi_(line)), 21);
    assert.match(StripAnsi_(line), /[▀▄█ ]{21}/);
  }
  // 欢迎头部浅黄色主色（#FFE466）与高光
  assert.ok(TUI_COLORS.pikachu.includes("255;228;102"));
  assert.ok(TUI_COLORS.pikachuShimmer.includes("255;246;196"));
  const has_color = !(process.env.NO_COLOR && process.env.FORCE_COLOR !== "1") && process.env.FORCE_COLOR !== "0";
  if (has_color) {
    const raw = lines.join("\n");
    assert.ok(raw.includes("247;214;49"), "皮卡丘身体黄应取自参考图 #F7D631");
    assert.ok(raw.includes("195;163;41"), "暗黄阴影应取自参考图 #C3A329");
    assert.ok(raw.includes("247;102;80"), "红脸颊应取自参考图 #F76650");
    assert.ok(raw.includes("49;49;49"), "深色轮廓应取自参考图 #313131");
    assert.ok(raw.includes("48;2;") || raw.includes("38;2;247;214;49"), "应使用半块字符上色");
  }
});

test("欢迎头部：像素皮卡丘 + 浅黄色标题 + 模型/effort/目录", () => {
  const lines = BuildWelcomeLines_({
    title: "sessionDae CLI",
    version: "1.0.0",
    model: "deepseek-v4-flash",
    effort: "high",
    cwd: "C:/proj",
  });
  assert.equal(lines.length, 10);
  const clean = StripAnsi_(lines.join("\n"));
  assert.match(clean, /sessionDae CLI v1\.0\.0/);
  assert.match(clean, /deepseek-v4-flash · effort high/);
  assert.match(clean, /C:\/proj/);
  // 信息行与 10 行像素吉祥物垂直居中对齐（第 4-6 行）
  assert.ok(StripAnsi_(lines[3]).includes("sessionDae CLI"));
  assert.ok(StripAnsi_(lines[4]).includes("deepseek-v4-flash"));
  assert.ok(StripAnsi_(lines[5]).includes("C:/proj"));
  // 标题使用浅黄色
  const has_color = !(process.env.NO_COLOR && process.env.FORCE_COLOR !== "1") && process.env.FORCE_COLOR !== "0";
  if (has_color) assert.ok(lines[3].includes("255;228;102"));
});

test("GlimmerIndex_：50ms 步进、周期 = 文本长度 + 20、两端 10 列在屏幕外", () => {
  assert.equal(GlimmerIndex_(4, 0), -10);
  assert.equal(GlimmerIndex_(4, 49), -10);
  assert.equal(GlimmerIndex_(4, 50), -9);
  assert.equal(GlimmerIndex_(4, 500), 0);
  assert.equal(GlimmerIndex_(4, 500 + 4 * 50), 4);
  assert.equal(GlimmerIndex_(4, (4 + 20) * 50), -10, "一个周期后循环回起点");
  assert.equal(GlimmerIndex_(0, 0), -10);
  assert.equal(GlimmerIndex_(4, -100), -10);
});

test("InterpolateRgb_：线性插值与越界夹紧", () => {
  assert.deepEqual(InterpolateRgb_([0, 0, 0], [100, 200, 50], 0), [0, 0, 0]);
  assert.deepEqual(InterpolateRgb_([0, 0, 0], [100, 200, 50], 1), [100, 200, 50]);
  assert.deepEqual(InterpolateRgb_([0, 0, 0], [100, 200, 50], 0.5), [50, 100, 25]);
  assert.deepEqual(InterpolateRgb_([10, 10, 10], [20, 20, 20], -1), [10, 10, 10]);
  assert.deepEqual(InterpolateRgb_([10, 10, 10], [20, 20, 20], 2), [20, 20, 20]);
});

test("Shimmer_：淡黄色渐变（基色 → 高光）、无前置图标、无颜色退化", () => {
  const text = "思考中…";
  const out = Shimmer_(text, 1);
  assert.equal(StripAnsi_(out), text, "去掉颜色后应与原文一致（无前置图标）");
  const has_color = !(process.env.NO_COLOR && process.env.FORCE_COLOR !== "1") && process.env.FORCE_COLOR !== "0";
  if (has_color) {
    // glimmer=1："思" 距离 1 → 中间色；"考" 距离 0 → 高光色；"中" 距离 1；"…" 距离 2 → 基色
    assert.ok(out.includes("\x1b[38;2;255;246;196m"), "高光列应为浅黄高光 #FFF6C4");
    assert.ok(out.includes("\x1b[38;2;245;228;165m"), "邻近列应为中间渐变 #F5E4A5");
    assert.ok(out.includes("\x1b[38;2;234;210;134m"), "远处应为柔和浅黄基色 #EAD286");
    assert.ok(out.endsWith(TUI_COLORS.reset));
  } else {
    assert.equal(out, text);
  }
  assert.equal(Shimmer_("", 0), "");
});
