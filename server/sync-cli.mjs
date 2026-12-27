// web/server/sync-cli.mjs
//
// CLI entrypoint: sessionDae sync (sessionDae sync spec §5.1).
//
// Pulls the gateway model list once and lands it in both consumers:
//   ~/.claude/cache/models.json  (sessionDae CLI via SESSIONDAE_MODELS_CACHE)
//   ~/.codex/model-catalog.json  (codex `/model` picker)
// plus ensures ~/.codex/config.toml names the catalog.
//
// Exit codes are the script contract:
//   0 — everything landed
//   1 — not logged in / pull failed / partial land / bad argv
//
// Usage: node sync-cli.mjs [--refresh] [--json]
// Run:   sessionDae sync [--refresh] [--json]

import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

import { RELAY_DEVICE_SERVER_URL } from "./services/relay-device-flow.mjs";
import { RunModelSyncQuiet_ } from "./services/model-sync.mjs";

/**
 * Usage text shared by `--help` and the unknown-argument error.
 * The launcher wrappers (install.sh / install.ps1) embed a shorter copy in
 * their top-level help — keep the two in sync.
 */
export const USAGE_TEXT = `Usage: sessionDae sync [--refresh] [--json]

Pull the latest gateway model list and sync it to this machine:
  ~/.claude/cache/models.json   (sessionDae CLI model cache)
  ~/.codex/model-catalog.json   (codex /model picker, OpenAI-family only)

Options:
  --refresh   Ask relay to rebuild its model snapshot first (admin only;
              falls back to the cached list when not permitted).
  --json      Print a single-line JSON report instead of the human summary.
  -h, --help  Show this help and exit.
`;

/**
 * @param {string[]} argv
 * @returns {{kind:'run', refresh:boolean, json:boolean}
 *          |{kind:'help'}
 *          |{kind:'unknown', arg:string}}
 */
export function ParseArgs_(argv = []) {
  let refresh = false;
  let json = false;
  for (const arg of argv) {
    if (arg === "--refresh") refresh = true;
    else if (arg === "--json") json = true;
    else if (arg === "-h" || arg === "--help" || arg === "help") return { kind: "help" };
    else return { kind: "unknown", arg: String(arg) };
  }
  return { kind: "run", refresh, json };
}

/**
 * Human-readable report (spec §5.6). Failures are rendered too — a
 * half-landed sync must show BOTH halves' status.
 */
/**
 * Human lines for the endpoint half of the report. Lives here (not in
 * model-sync) because it is a rendering concern; the service returns data.
 */
export function RenderEndpointLines_(ep) {
  const out = [];
  const claude = ep?.claude;
  if (claude?.ok) {
    if (claude.action === "rewritten") out.push(`  settings.json  网关已修正 → ${claude.value}`);
    else if (claude.action === "created") out.push(`  settings.json  已创建（${claude.value}）`);
    else if (claude.action === "skipped") out.push(`  settings.json  自定义网关（${claude.value}），未改动`);
    else out.push(`  settings.json  ${claude.value}`);
  } else if (claude) {
    out.push(`  settings.json  ✗ ${claude.error}`);
  }

  const codex = ep?.codex;
  if (codex?.ok) {
    if (codex.action === "rewritten") {
      const pairs = (codex.changes || []).map((c) => `${c.from} → ${c.to}`).join("; ");
      out.push(`  config.toml    网关已修正：${pairs}`);
    } else if (codex.action === "seeded") {
      out.push("  config.toml    已补建 provider 骨架");
    } else if (codex.action === "skipped") {
      out.push(codex.reason === "personal" ? "  config.toml    个人订阅，跳过" : "  config.toml    codex 未安装，跳过");
    } else {
      out.push("  config.toml    网关已是正确值");
    }
  } else if (codex) {
    out.push(`  config.toml    ✗ ${codex.error}`);
  }
  return out;
}

export function FormatHumanReport_(report) {
  const lines = [];
  const ok = report?.ok === true;
  lines.push(`模型列表: ${report?.gateway_count ?? 0} 个（bifrost${report?.fetched_at ? `，${report.fetched_at}` : ""}）`);

  const cache = report?.sessionDae_cache || {};
  lines.push(
    `  sessionDae 缓存  ${cache.written ? "已写入" : "未写入"} ${cache.path || ""}${cache.written ? `（${cache.count} 个）` : ""}`,
  );

  const catalog = report?.codex_catalog;
  if (catalog?.skipped === "personal") {
    lines.push("  codex 目录     个人订阅，跳过");
  } else if (catalog && catalog.ok) {
    const added = Array.isArray(catalog.added) ? catalog.added : [];
    const removed = Array.isArray(catalog.removed) ? catalog.removed : [];
    const managed_count = Number.isFinite(catalog.managed_count) ? catalog.managed_count : (catalog.count ?? 0);
    lines.push(
      `  codex 目录     ${catalog.written ? "已写入" : "未变"} ${catalog.path || ""}` +
      `（${managed_count} 个模型条目；新增 ${added.length}${added.length ? `: ${added.join(", ")}` : ""}；` +
      `移除 ${removed.length}${removed.length ? `: ${removed.join(", ")}` : ""}；保留 ${catalog.kept ?? 0} 个自定义条目）`,
    );
    if (catalog.backup_path) lines.push(`  备份           ${catalog.backup_path}`);
    const validated = catalog.validated === true;
    const template = catalog.template_source === "codex" ? "本机 codex 原生目录" : "内置模板";
    lines.push(`  条目模板       ${template}`);
    // validated=false has two causes with very different meanings: codex is
    // simply absent, or codex exists but could not run (inconclusive). Say which.
    const inconclusive = Array.isArray(catalog.warnings) && catalog.warnings.includes("validation_inconclusive");
    lines.push(
      `  校验           ${validated
        ? "codex debug models 通过"
        : inconclusive ? "未完成（codex 存在但未能运行，文件已写入）" : "未校验（未找到可用的 codex CLI）"}`,
    );
  } else if (catalog) {
    lines.push(`  codex 目录     失败：${catalog.error || "未知错误"}`);
  } else {
    lines.push("  codex 目录     未执行");
  }

  const config = report?.config_toml;
  if (config) {
    if (config.action === "skipped" && catalog?.skipped === "personal") lines.push("  config.toml    个人订阅，跳过模型目录配置");
    else if (config.action === "present") lines.push(`  config.toml    model_catalog_json 已存在（${config.value}）`);
    else if (config.action === "inserted") lines.push(`  config.toml    已补写 model_catalog_json = "${config.value}"`);
    else if (config.action === "foreign") lines.push(`  config.toml    指向其他目录（${config.value || "空"}），未改动`);
    else lines.push(`  config.toml    ${config.warning || "处理失败"}`);
  } else {
    lines.push("  config.toml    未执行");
  }

  // Endpoint convergence (the "either command fixes both" contract).
  const ep = report?.endpoints;
  if (ep) {
    lines.push(...RenderEndpointLines_(ep));
  } else {
    lines.push("  endpoint       未执行");
  }

  for (const w of report?.warnings || []) lines.push(`  ⚠ ${w}`);
  for (const e of report?.errors || []) {
    if (e === "not_logged_in") {
      lines.push("  ✗ 未登录（或登录已过期）—— 请先运行 sessionDae login");
    } else {
      lines.push(`  ✗ ${e}`);
    }
  }
  lines.push(ok ? "  ✓ 同步完成" : "  ✗ 同步未完全成功");
  return lines.join("\n");
}

/**
 * @param {string[]} [argv]
 * @param {{print?: (line:string)=>void, print_err?: (line:string)=>void,
 *          model_sync?: Function, home_dir?: string, server_url?: string}} [deps]
 * @returns {Promise<number>} exit code
 */
export async function Main(argv = process.argv.slice(2), deps = {}) {
  const {
    print = (line) => process.stdout.write(line + "\n"),
    print_err = (line) => process.stderr.write(line + "\n"),
    model_sync = RunModelSyncQuiet_,
    home_dir = process.env.HOME || homedir(),
    server_url = process.env.RELAY_DEVICE_SERVER_URL || RELAY_DEVICE_SERVER_URL,
  } = deps;

  const parsed = ParseArgs_(argv);
  if (parsed.kind === "help") {
    print(USAGE_TEXT);
    return 0;
  }
  if (parsed.kind === "unknown") {
    print_err(`sessionDae sync: unknown argument '${parsed.arg}'`);
    print_err(USAGE_TEXT);
    return 1;
  }

  let report;
  try {
    report = await model_sync({ home_dir, server_url, refresh: parsed.refresh });
  } catch (err) {
    return Fail_(parsed.json, `同步失败: ${err?.message || err}`, print, print_err);
  }
  if (!report || typeof report !== "object") {
    return Fail_(parsed.json, "同步失败: 未返回报告", print, print_err);
  }

  if (parsed.json) {
    print(JSON.stringify(report));
  } else {
    print(FormatHumanReport_(report));
  }
  return report.ok === true ? 0 : 1;
}

/**
 * Error path that still honours `--json`: scripts parse stdout, so a human
 * Chinese line there would break them. The stderr line carries the message in
 * both modes.
 */
function Fail_(json, message, print, print_err) {
  print_err(`  ✗ ${message}`);
  if (json) print(JSON.stringify({ ok: false, errors: [message] }));
  else print(`  ✗ ${message}`);
  return 1;
}

// ---------------------------------------------------------------------------
// Executable guard
// ---------------------------------------------------------------------------

if (
  typeof import.meta.url === "string" &&
  typeof process.argv[1] === "string" &&
  fileURLToPath(import.meta.url) === process.argv[1]
) {
  Main()
    .then((code) => {
      if (typeof code === "number") process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(`sessionDae sync: ${err.message}\n`);
      process.exitCode = 1;
    });
}