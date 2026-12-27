#!/usr/bin/env node
// sessionDae/scripts/sync-assets.mjs
//
// 把前端运行所需的静态资源从 node_modules 同步到 client/public/：
//   - pdfjs-dist/cmaps/*.bcmap → client/public/pdfjs/cmaps/（PDF 预览的中文/日文等字符映射表；
//     前端 pdf-preview.ts 通过 /pdfjs/cmaps/<name>.bcmap 访问它们）
//
// 用法: node scripts/sync-assets.mjs

import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const srcDir = resolve(root, "client/node_modules/pdfjs-dist/cmaps");
const destDir = resolve(root, "client/public/pdfjs/cmaps");

if (!existsSync(srcDir)) {
  console.error(`[sync-assets] pdfjs-dist cmaps not found: ${srcDir}（请先在 client/ 执行 npm install）`);
  process.exit(1);
}
rmSync(destDir, { recursive: true, force: true });
mkdirSync(destDir, { recursive: true });
let n = 0;
for (const f of readdirSync(srcDir)) {
  if (!f.endsWith(".bcmap")) continue;
  cpSync(join(srcDir, f), join(destDir, f));
  n++;
}
console.log(`[sync-assets] copied ${n} PDF cmap files -> client/public/pdfjs/cmaps/`);

