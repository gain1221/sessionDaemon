#!/usr/bin/env node
// sessionDae/cli/index.mjs
//
// sessionDae 自有本地 CLI 入口：
//   - 由服务端在 PTY 中拉起（交互模式 + OSC 9997/9998/9999 协议）；
//   - 也可在终端独立运行：`node cli/index.mjs` / `cli/sessiondae(.cmd)`；
//   - `-p/--print` 单次模式；`--version` 供服务端能力探针使用。

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ParseArgs_, FormatHelp_, CLI_VERSION, PROTOCOL_VERSION } from "./src/args.mjs";
import { BuildCliConfig_, ConfigError } from "./src/config.mjs";
import { RunInteractive_ } from "./src/app/interactive.mjs";
import { RunPrint_ } from "./src/app/print.mjs";

export async function Main_(argv = process.argv.slice(2)) {
  const args = ParseArgs_(argv);
  if (args.version) {
    // 服务端 cli-capability 探针取首 token 作为版本号（要求 >= 2.1.87 才启用气泡臂）。
    process.stdout.write(`${PROTOCOL_VERSION} (sessionDae CLI ${CLI_VERSION})\n`);
    return 0;
  }
  if (args.help) {
    process.stdout.write(FormatHelp_() + "\n");
    return 0;
  }
  let config;
  try {
    config = BuildCliConfig_(args);
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`sessionDae CLI：${err.message}\n`);
      return 1;
    }
    process.stderr.write(`sessionDae CLI 配置错误：${err?.message || err}\n`);
    return 1;
  }
  if (config.print_mode) {
    return await RunPrint_(config, args);
  }
  await RunInteractive_(config, args);
  return 0;
}

const is_entry = (() => {
  try {
    return process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
})();

if (is_entry) {
  Main_(process.argv.slice(2)).then((code) => {
    if (typeof code === "number" && code !== 0) process.exitCode = code;
  }).catch((err) => {
    process.stderr.write(`sessionDae CLI 启动失败：${err?.stack || err}\n`);
    process.exitCode = 1;
  });
}
