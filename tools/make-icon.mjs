#!/usr/bin/env node
// sessionDae/tools/make-icon.mjs
//
// 生成应用图标（纯 Node、零依赖）：深蓝圆角方块 + 浅黄色终端提示符「>_」
//   - desktop/assets/icon.ico（多尺寸：16/24/32/48/64/128/256，每项为 PNG 数据，Vista+ 支持）
//   - desktop/assets/icon.png（256x256 预览图）

import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const OUT_DIR = resolve(ROOT, "desktop/assets");

// ---------- PNG 编码 ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function Crc32_(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function PngChunk_(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(Crc32_(body), 0);
  return Buffer.concat([len, body, crc]);
}
/** rgba: Uint8Array(width*height*4) → PNG Buffer */
export function EncodePng_(rgba, width, height) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    PngChunk_("IHDR", ihdr),
    PngChunk_("IDAT", deflateSync(raw, { level: 9 })),
    PngChunk_("IEND", Buffer.alloc(0)),
  ]);
}

// ---------- SDF 绘图（逻辑坐标 0..256） ----------
function Clamp_(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
/** 圆角矩形有符号距离（中心 cx,cy 半宽 hw,半高 hh, 圆角 r） */
function SdRoundRect_(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  const ax = Math.max(qx, 0), ay = Math.max(qy, 0);
  return Math.sqrt(ax * ax + ay * ay) + Math.min(Math.max(qx, qy), 0) - r;
}
/** 点到线段距离 */
function DistSegment_(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay;
  const wx = px - ax, wy = py - ay;
  const len2 = vx * vx + vy * vy || 1;
  const t = Clamp_((wx * vx + wy * vy) / len2, 0, 1);
  const dx = px - (ax + vx * t), dy = py - (ay + vy * t);
  return Math.sqrt(dx * dx + dy * dy);
}
function Mix_(a, b, t) { return a + (b - a) * t; }

// 设计参数（256 逻辑画布）
const BG_TOP = [30, 41, 59];      // #1E293B
const BG_BOTTOM = [11, 18, 32];   // #0B1220
const ACCENT = [255, 228, 102];   // #FFE466 浅黄（皮卡丘主题）
const ACCENT_BRIGHT = [255, 246, 196]; // #FFF6C4
const BORDER = [255, 255, 255];

/** 单个采样点（逻辑坐标）→ [r,g,b,a]（0..255，a 0|1） */
function Sample_(x, y) {
  // 背景圆角方块（留 6 逻辑像素外边距避免贴边裁剪）
  const dBg = SdRoundRect_(x, y, 128, 128, 122, 122, 52);
  if (dBg > 0) return [0, 0, 0, 0];
  // 背景垂直渐变
  const t = Clamp_(y / 256, 0, 1);
  let r = Mix_(BG_TOP[0], BG_BOTTOM[0], t);
  let g = Mix_(BG_TOP[1], BG_BOTTOM[1], t);
  let b = Mix_(BG_TOP[2], BG_BOTTOM[2], t);
  // 内描边高光（沿圆角边缘 2.2 逻辑像素的细线，低透明度叠加）
  const edge = Math.abs(dBg);
  if (edge < 3.2) {
    const k = (1 - edge / 3.2) * 0.10;
    r = Mix_(r, BORDER[0], k); g = Mix_(g, BORDER[1], k); b = Mix_(b, BORDER[2], k);
  }
  // 提示符 chevron：A(74,80) → B(124,128) → C(74,176)，线宽 24 圆头圆角
  const half = 12;
  const dChev = Math.min(
    DistSegment_(x, y, 74, 80, 124, 128),
    DistSegment_(x, y, 124, 128, 74, 176),
  ) - half;
  if (dChev <= 0) { r = ACCENT[0]; g = ACCENT[1]; b = ACCENT[2]; }
  // 下划线光标块：圆角矩形 x 146..204, y 160..182
  const dCursor = SdRoundRect_(x, y, 175, 171, 29, 11, 10);
  if (dCursor <= 0) { r = ACCENT_BRIGHT[0]; g = ACCENT_BRIGHT[1]; b = ACCENT_BRIGHT[2]; }
  return [r, g, b, 255];
}

/** 渲染指定尺寸的 RGBA 位图（超采样抗锯齿） */
export function RenderIcon_(size) {
  const ss = size <= 24 ? 12 : size <= 48 ? 6 : size <= 128 ? 4 : 3;
  const W = size * ss;
  const out = new Uint8Array(size * size * 4);
  const acc = new Float64Array(4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      acc[0] = acc[1] = acc[2] = acc[3] = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const lx = ((px * ss + sx + 0.5) / W) * 256;
          const ly = ((py * ss + sy + 0.5) / W) * 256;
          const c = Sample_(lx, ly);
          const a = c[3] / 255;
          acc[0] += c[0] * a; acc[1] += c[1] * a; acc[2] += c[2] * a; acc[3] += a;
        }
      }
      const n = ss * ss;
      const a = acc[3] / n; // 0..1
      const i = (py * size + px) * 4;
      if (a <= 0.0001) {
        out[i] = out[i + 1] = out[i + 2] = out[i + 3] = 0;
      } else {
        out[i] = Math.round(Clamp_(acc[0] / acc[3], 0, 255));
        out[i + 1] = Math.round(Clamp_(acc[1] / acc[3], 0, 255));
        out[i + 2] = Math.round(Clamp_(acc[2] / acc[3], 0, 255));
        out[i + 3] = Math.round(a * 255);
      }
    }
  }
  return out;
}

/** 多尺寸 ICO：[{size, png}] → ICO Buffer */
export function BuildIco_(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);
  const dir = Buffer.alloc(16 * entries.length);
  let offset = 6 + dir.length;
  entries.forEach((e, i) => {
    const o = i * 16;
    dir.writeUInt8(e.size >= 256 ? 0 : e.size, o);
    dir.writeUInt8(e.size >= 256 ? 0 : e.size, o + 1);
    dir.writeUInt8(0, o + 2);
    dir.writeUInt8(0, o + 3);
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(e.png.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += e.png.length;
  });
  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

// 兼容旧导出名（单 PNG → 单 entry ICO）
export function PngToIco_(pngBytes) {
  const w = pngBytes.readUInt32BE(16);
  const h = pngBytes.readUInt32BE(20);
  return BuildIco_([{ size: Math.max(w, h), png: pngBytes }]);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  mkdirSync(OUT_DIR, { recursive: true });
  const sizes = [256, 128, 64, 48, 32, 24, 16];
  const entries = sizes.map((size) => ({ size, png: EncodePng_(RenderIcon_(size), size, size) }));
  writeFileSync(resolve(OUT_DIR, "icon.ico"), BuildIco_(entries));
  writeFileSync(resolve(OUT_DIR, "icon.png"), entries[0].png);
  console.log(`[make-icon] icon.ico (${sizes.join("/")}) + icon.png written, ${entries[0].png.length} bytes (256px)`);
}
