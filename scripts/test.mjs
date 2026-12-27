#!/usr/bin/env node
// sessionDae/scripts/test.mjs
//
// 全量测试入口（默认不含浏览器 e2e）：
//   1. 后端单测 + 集成冒烟 + 开发桥接 CLI 协议测试：node --test server/__tests__/*.test.mjs tools/mock-cli/*.test.mjs
//   2. 前端类型检查（tsc --noEmit）与单元测试（vitest run）
//   3. 可选：--e2e 运行 tools/e2e/run-e2e.mjs（系统 Edge）
//
// 用法: node scripts/test.mjs [--e2e] [--skip-client]

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
// Windows 下 fileURLToPath 在 cwd 为小写盘符（c:\...）时会得到小写盘符路径；
// 部分 Vite/Vitest 版本处理小写盘符 cwd 会报错，这里统一规范成大写盘符。
const NormalizeWinDrive_ = (p) => (process.platform === "win32" && /^[a-z]:/.test(p) ? p[0].toUpperCase() + p.slice(1) : p);
const ROOT = NormalizeWinDrive_(resolve(__dirname, ".."));
const args = new Set(process.argv.slice(2));
const results = [];

function Step_(name, cmd, cmdArgs, cwd = ROOT) {
  console.log(`\n━━━ ${name} ━━━`);
  const r = spawnSync(cmd, cmdArgs, { cwd, stdio: "inherit", shell: process.platform === "win32" });
  const ok = r.status === 0;
  results.push({ name, ok });
  if (!ok) console.error(`[test] FAILED: ${name}`);
  return ok;
}

function Node_(name, script, extra = [], cwd = ROOT) {
  return Step_(name, process.execPath, [script, ...extra], cwd);
}

// 1) 后端 + 桥接 CLI 测试
const serverTests = readdirSync(join(ROOT, "server/__tests__")).filter((f) => f.endsWith(".test.mjs")).map((f) => join("server/__tests__", f));
const mockTests = readdirSync(join(ROOT, "tools/mock-cli")).filter((f) => f.endsWith(".test.mjs")).map((f) => join("tools/mock-cli", f));
const cliTests = readdirSync(join(ROOT, "cli/__tests__")).filter((f) => f.endsWith(".test.mjs")).map((f) => join("cli/__tests__", f));
let ok = Step_("后端 + 自有 CLI + 桥接 CLI 测试（node --test）", process.execPath, ["--test", ...serverTests, ...cliTests, ...mockTests], ROOT);

// 2) 前端类型检查 + 单测
if (!args.has("--skip-client")) {
  const clientDir = join(ROOT, "client");
  const tscBin = join(clientDir, "node_modules", "typescript", "bin", "tsc");
  const vitestBin = join(clientDir, "node_modules", "vitest", "vitest.mjs");
  ok = Step_("前端类型检查（tsc --noEmit）", process.execPath, [tscBin, "--noEmit"], clientDir) && ok;
  if (existsSync(vitestBin)) ok = Step_("前端单元测试（vitest）", process.execPath, [vitestBin, "run"], clientDir) && ok;
}

// 3) 可选 e2e
if (args.has("--e2e")) ok = Node_("浏览器 e2e（系统 Edge）", join(ROOT, "tools/e2e/run-e2e.mjs")) && ok;

console.log("\n════════════ 汇总 ════════════");
for (const r of results) console.log(`  ${r.ok ? "✔" : "✖"} ${r.name}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n[test] ${results.length - failed}/${results.length} 组通过${ok ? "" : "（存在失败）"}`);
process.exit(ok ? 0 : 1);
