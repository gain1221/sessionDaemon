#!/usr/bin/env node
// sessionDae/tools/make-icon.mjs
//
// 生成桌面图标：从桌宠素材（256x256 PNG，client/public/assets/buddy--n8iXted.png）构造
//   - desktop/assets/icon.ico（ICO 容器内嵌 PNG 数据，Vista+ 支持，256 色深 32）
//   - desktop/assets/icon.png（原样拷贝，供其他平台使用）

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const SRC = resolve(ROOT, "client/public/assets/buddy--n8iXted.png");
const OUT_DIR = resolve(ROOT, "desktop/assets");

export function PngToIco_(pngBytes) {
  if (pngBytes.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
  const width = pngBytes.readUInt32BE(16);
  const height = pngBytes.readUInt32BE(20);
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);  // reserved
  header.writeUInt16LE(1, 2);  // type: icon
  header.writeUInt16LE(1, 4);  // count
  const entry = Buffer.alloc(16);
  entry.writeUInt8(width >= 256 ? 0 : width, 0);
  entry.writeUInt8(height >= 256 ? 0 : height, 1);
  entry.writeUInt8(0, 2);      // palette
  entry.writeUInt8(0, 3);      // reserved
  entry.writeUInt16LE(1, 4);   // planes
  entry.writeUInt16LE(32, 6);  // bit count
  entry.writeUInt32LE(pngBytes.length, 8);
  entry.writeUInt32LE(22, 12); // offset = 6 + 16
  return Buffer.concat([header, entry, pngBytes]);
}

const png = readFileSync(SRC);
mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(resolve(OUT_DIR, "icon.ico"), PngToIco_(png));
writeFileSync(resolve(OUT_DIR, "icon.png"), png);
console.log(`[make-icon] icon.ico + icon.png written from ${SRC.split(/[\\/]/).pop()} (${png.readUInt32BE(16)}x${png.readUInt32BE(20)}, ${png.length} bytes)`);
