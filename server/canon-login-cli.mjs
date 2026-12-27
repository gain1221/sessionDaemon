// web/server/canon-login-cli.mjs
//
// CLI entrypoint: sessionDae login
//
// File name is historical (pre-bifrost "canon login"): the installer and
// package-all.sh reference this exact path, so it is kept. The implementation
// is the relay device-login flow — no Canon calls.
//
// Performs the relay device-login flow (mirrors the web UI's login) and
// persists the resulting credential in ~/.sessionDae/relay-device.json
// so every relay-federated tool shares one login session.
//
// Usage: node canon-login-cli.mjs
// Run:   sessionDae login

import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

import {
  RELAY_DEVICE_SERVER_URL,
  BuildRelayDeviceLoginUrl_,
  StartRelayDeviceFlow,
  LogPendingVerification,
  OpenRelayDeviceSubscription,
} from "./services/relay-device-flow.mjs";
// t-10 (spec §4.2 fourth write path): the CLI leg rides the single credential
// write funnel. Static imports safe here: this file is an entry leaf
// (nothing imports it), so these edges cannot close a cycle.
import { ApplyDeviceFlowResult_ } from "./services/relay-device-auth.mjs";
import { SOURCE_CLI_LOGIN } from "./services/owner-claim.mjs";
// 接管成功后打印轮换后的 machine-id（回读盘面，不信 funnel 返回值）。
import { ReadIdentity_ } from "./services/machine-identity.mjs";
import { ReadServerPortFile_ } from "./services/server-port-file.mjs";
// sessionDae sync spec §5.5: a successful login also refreshes the model-list
// projections (codex catalog + sessionDae CLI cache). Warn-only by construction —
// model-sync is a leaf service, so this edge cannot close a cycle.
import { RunModelSyncQuiet_ } from "./services/model-sync.mjs";
// login-nudge 必须带本机 token（2026-12-08 之后 loopback 不再免鉴权）。
import { ReadLocalToken_, LOCAL_TOKEN_HEADER } from "./services/local-token.mjs";
// `login --rebind`: derive a fresh machine identity when the local one was
// inherited from the previous owner of this box (see machine-rebind.mjs).
import { HealMachineIdentityForAccount_ } from "./services/machine-rebind.mjs";

const DEFAULT_SERVER_URL = RELAY_DEVICE_SERVER_URL;

// Spec 2026-11-24-login-immediate-node-visible §4.1: bounded loopback poke.
export const NUDGE_TIMEOUT_MS = 3000;

/**
 * Best-effort: tell a locally-running sessionDae server that login just
 * completed, so it re-registers with the relay immediately instead of waiting
 * out relay-machine-client's no-token backoff (3/5/10/30s) — and so
 * node-view-consumer, which never retries a failed Start(), reconnects at all.
 *
 * Contract: never throws, never affects the login exit code. A missing server
 * is the expected case on a fresh install; a 404 means an older server without
 * the route. Both degrade to the pre-existing slower path.
 *
 * spec 2026-12-09 §4.3 (B6)：2026-12-08 之后 loopback 也要本机凭证 —— 只带
 * `X-SessionDae-Nudge` 的请求恒 401，nudge 实际是死的。这里带上
 * `x-sessiondae-local-token`（只读 `~/.sessionDae/local-token`，绝不创建）；
 * 读不到就不带，行为退化为今天的 warn-only。
 *
 * @param {{port?: number|string, fetch_impl?: typeof fetch, print?: (line: string) => void,
 *          home_dir?: string, read_local_token?: (home_dir: string) => string|null}} opts
 * @returns {Promise<boolean>} true when the server acknowledged the nudge
 */
export const NUDGE_IDENTITY_TIMEOUT_MS = 2000;

/**
 * spec 2026-12-10-port-busy-headless-fallback §4.4：确认目的端口上跑的是**本实例**。
 *
 * 共享机器上配置端口可能属于其他用户的实例；把 `x-sessiondae-local-token` 发过去
 * 就是凭据泄漏。`/api/instance` 是 pre-auth 公开路径，返回 machine_id_prefix ——
 * 与本机 machine-id 前缀比对，一致才算「我的服务」。拿不到身份/探测失败一律
 * fail closed（不发 token、不 nudge，节点交给 30s 兜底注册）。
 *
 * @returns {Promise<boolean>}
 */
export async function ProbeLocalInstanceIdentity_({
  port,
  home_dir,
  fetch_impl,
  timeout_ms = NUDGE_IDENTITY_TIMEOUT_MS,
} = {}) {
  let expected_prefix = "";
  try {
    expected_prefix = String(ReadIdentity_({ home_dir }).machine_id || "").slice(0, 8);
  } catch { /* 无身份 = 不可能证实是自己的实例 */ }
  if (!expected_prefix) return false;
  const fetch_fn = fetch_impl || globalThis.fetch;
  try {
    const resp = await fetch_fn(`http://127.0.0.1:${port}/api/instance`, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeout_ms),
    });
    if (typeof resp?.json !== "function") return false;
    const body = await resp.json();
    return PrefixMatches_(body?.machine_id_prefix, expected_prefix);
  } catch {
    return false;
  }
}

function PrefixMatches_(body_prefix, expected_prefix) {
  return typeof body_prefix === "string" && body_prefix.length > 0 && body_prefix === expected_prefix;
}

export async function NudgeLocalServer_({
  port,
  fetch_impl,
  print = (line) => process.stdout.write(line + "\n"),
  home_dir = process.env.HOME || homedir(),
  read_local_token = ReadLocalToken_,
  read_port_file = ReadServerPortFile_,
  // spec §4.4：身份核对是发 token 的前置条件；测试可注入结果。
  probe_identity = ProbeLocalInstanceIdentity_,
} = {}) {
  // 端口来源（spec §4.4）：本实例自己对实际监听端口的记录优先（端口回退后
  // 它就是唯一真相）；没有记录才退回「环境变量 PORT / 3000」——那是旧服务端
  // 与 fresh install 的路径。
  let file_port = null;
  try { file_port = read_port_file(home_dir)?.port ?? null; } catch { file_port = null; }
  const raw = Number.isInteger(file_port) && file_port > 0
    ? file_port
    : (port ?? process.env.PORT ?? 3000);
  const p = Number(raw);
  if (!Number.isFinite(p) || p <= 0) return false;
  const fetch_fn = fetch_impl || globalThis.fetch;
  // 身份核对：不是本实例（或无法证实）→ 绝不发 token。
  let is_ours = false;
  try { is_ours = (await probe_identity({ port: p, home_dir, fetch_impl: fetch_fn })) === true; } catch { is_ours = false; }
  if (!is_ours) {
    print("  · 本机服务未运行或端口属于其他实例，跳过即时通知（服务启动后自动注册）");
    return false;
  }
  const headers = { "Content-Type": "application/json", "X-SessionDae-Nudge": "1" };
  let local_token = null;
  try { local_token = read_local_token(home_dir); } catch { local_token = null; }
  if (typeof local_token === "string" && local_token.length > 0) {
    headers[LOCAL_TOKEN_HEADER] = local_token;
  }
  try {
    const resp = await fetch_fn(`http://127.0.0.1:${p}/api/relay/login-nudge`, {
      method: "POST",
      headers,
      body: "{}",
      signal: AbortSignal.timeout(NUDGE_TIMEOUT_MS),
    });
    if (resp.status === 200) {
      print("  · 已通知本机服务立即注册节点");
      return true;
    }
    print("  · 本机服务未响应即时通知，节点将由服务自动注册");
    return false;
  } catch {
    print("  · 本机服务未运行，跳过即时通知（服务启动后自动注册）");
    return false;
  }
}

/**
 * Usage text shared by `canon --help` (stdout) and the unknown-command error
 * (stderr). The shell wrapper also embeds a copy for the bare `canon` case
 * (see scripts/installer/install.sh) — keep the two in sync.
 */
export const USAGE_TEXT = `Usage: canon login [--rebind]

Log in this machine via relay device flow and pull your client configs
(~/.claude/settings.json, ~/.codex/...). Same as \`sessionDae login\`.

Every login re-authorizes and takes over this machine for the account that
just logged in: on a box handed over from someone else (cloned image / copied
home) the previous owner claim and the inherited machine identity are backed
up, a fresh identity is registered under your account, and the previous
owner's machine is NOT touched.

  canon login             Log in (opens a URL to authorize on any browser)
  canon login --rebind    Compatibility alias — identical to \`canon login\`.
  canon --help            Show this help
`;

/**
 * Classify the argv of the canon entrypoint.
 *
 * Three callers share this function:
 *   - `sessionDae login` (install.sh / install.ps1 STRIP the `login` keyword
 *     before exec'ing this file, so argv is `[]` or, with flags,
 *     `["--rebind"]`) → legacy login contract
 *   - `canon login` / `canon --help` / `canon <typo>` (the wrapper passes argv
 *     through verbatim) → the canon surface
 *   - bare `node canon-login-cli.mjs` in tests/dev
 *
 * Empty argv therefore means login: `sessionDae login` passes nothing and
 * must keep working byte-for-byte (spec §3.2). A LEADING `--rebind` is the
 * same login with rebind: the launcher already consumed the `login` word, so
 * `sessionDae login --rebind` arrives here as `["--rebind"]` — which used to
 * fall through to "unknown command" and made the recovery path this very file
 * prints unusable.
 *
 * @param {string[]} [argv]
 * @returns {{kind: 'login', rebind: boolean} | {kind: 'help'} | {kind: 'unknown', arg: string}}
 */
export function ParseCanonArgs_(argv = []) {
  if (argv.length === 0) return { kind: "login", rebind: false };
  const first = argv[0];
  if (first === "login") return { kind: "login", rebind: argv.slice(1).includes("--rebind") };
  if (first === "--help" || first === "-h" || first === "help") {
    return { kind: "help" };
  }
  // Launcher-stripped flags: `sessionDae login --rebind` → ["--rebind"].
  // Only --rebind is a login flag today; any other leading flag stays an
  // unknown command (fail closed, never guess intent).
  if (first === "--rebind") {
    return { kind: "login", rebind: true };
  }
  return { kind: "unknown", arg: String(first) };
}

/**
 * Run the relay device-login flow to completion and persist the credential.
 *
 * @param {string[]} [argv]      - `login` (or empty) runs the flow; `--help`/`-h`/`help` prints usage; anything else is rejected
 * @param {object}   [deps]      - injectable dependencies for testing
 * @param {string}   [deps.home_dir]
 * @param {string}   [deps.server_url]
 * @param {function} [deps.make_store]    - 兼容 seam：fast path 删除后 CLI 不再自读凭证，
 *                                         凭证写入全部由 funnel 内的真实 store 完成
 * @param {function} [deps.fetch_impl]    - fetch implementation
 * @param {function} [deps.EventSourceImpl] - EventSource implementation
 * @param {function} [deps.print]        - (line) => void
 * @returns {Promise<number>} exit code (0 on success)
 */
export async function Main(argv = process.argv.slice(2), deps = {}) {
  const {
    home_dir = process.env.HOME || homedir(),
    server_url = process.env.RELAY_DEVICE_SERVER_URL || DEFAULT_SERVER_URL,
    fetch_impl,
    EventSourceImpl,
    print = (line) => process.stdout.write(line + "\n"),
    model_sync = RunModelSyncQuiet_,
    nudge_local_server = NudgeLocalServer_,
  } = deps;

  // argv gate BEFORE any state is read: --help must not touch the store or
  // the network, and an unknown subcommand must not write a credential.
  const parsed = ParseCanonArgs_(argv);
  if (parsed.kind === "help") {
    print(USAGE_TEXT);
    return 0;
  }
  if (parsed.kind === "unknown") {
    process.stderr.write(`canon: unknown command '${parsed.arg}'\n\n${USAGE_TEXT}`);
    return 1;
  }

  const base = server_url.replace(/\/+$/, "");

  // spec 2026-12-09 §4.3：fast path 已删除 —— `login` 永远重新授权。
  // 拷贝来的容器里，继承的 relay-device.json（token 未过期）+ owner.json（旧
  // owner）看起来与「本人重跑 login」完全一致，本地没有任何信号能区分二者；
  // 只有一次新的授权能区分。留着 fast path 就等于新用户永远拿不到登录链接
  // （打印 "Already logged in as <旧 owner>" 然后 exit 0）。


  // --- Start relay device flow (spec §4 v3) ---
  // relay /code returns {session_id, device_code, client_secret, expires_in}
  // (no verification_uri / user_code — relay now signs a local login session).
  // The printed link is relay's own device login page (GET /device/login),
  // bound to this session. The CLI runs on headless nodes and the operator
  // opens the link on ANOTHER device's browser, so the node's localhost/LAN
  // origin is never involved (unreachable on containers, 2026-11-06). The
  // page completes the SAME session; the headless device_token arrives via
  // the unchanged /wait/:device_code?client_type=headless subscription.
  const device = await StartRelayDeviceFlow({ server_url: base, fetch_impl });

  const login_url = BuildRelayDeviceLoginUrl_({ server_url: base, session_id: device.session_id });
  LogPendingVerification({ home_dir, login_url, session_id: device.session_id });

  print("");
  print("  Relay 登录：请在任意设备浏览器打开以下链接完成授权。");
  print("");
  print(`    URL:  ${login_url}`);
  print(`  Expires: in ${device.expires_in} seconds`);
  print("");
  print("  等待授权中…");
  print("");

  // --- Subscribe to SSE and wait for completion (UNCHANGED — headless variant) ---
  const handle = OpenRelayDeviceSubscription({
    server_url: base,
    device_code: device.device_code,
    EventSourceImpl,
  });

  let result;
  try {
    result = await handle.terminal;
  } catch (err) {
    print(`  ✗ 登录失败: ${err?.message || err}`);
    return 1;
  }

  if (result.status !== "complete") {
    const reason = result.error || result.status;
    print(`  ✗ 登录失败: ${reason}`);
    return 1;
  }

  // --- Judge-first-then-write funnel (spec §4.2 fourth write path) ---
  // The CLI writes NOTHING itself anymore. ApplyDeviceFlowResult_ (1) asks
  // relay who this is via the authenticated device/verify call — the blob's
  // own account is never trusted, (2) runs the owner claim state machine
  // (cli_login is a FIRST_CLAIM_SOURCE: an unclaimed node is claimed here —
  // v2 spec §5.1), and only then (3) writes owner.json + the credential
  // through the real RelayDeviceCredentialStore(home_dir), clears the peer
  // key/local credentials and fire-and-forgets the force projection fetch
  // (first_login vs idempotent_gap_fill is decided inside the funnel by the
  // same relay-device.json existence rule the old IsFirstLogin_ used).
  // ctx=null: no server-side side effects on the CLI path. A rejected verdict
  // (verify unreachable, …) = exit 1 with nothing written.
  //
  // allow_takeover（spec 2026-12-09 §4.2）：在本机 shell 跑 CLI 就是「本人在本机」
  // 的证明，因此新登录的账号直接接管 —— 备份旧 owner、轮换机器身份、写新凭证。
  // `parsed.rebind` 不再传给 funnel：`--rebind` 保留为兼容别名，行为与 `login` 相同。
  const verdict = await ApplyDeviceFlowResult_(home_dir, result, null, {
    server_url: base,
    fetch_impl,
    source: SOURCE_CLI_LOGIN,
    allow_takeover: true,
  });
  if (!verdict.ok) {
    // A code-less rejection (e.g. an fs error thrown by the owner-claim write)
    // must not print "登录失败: null".
    print(`  ✗ 登录失败: ${verdict.code || "login_failed"}`);
    // 接管中途失败时把备份位置告诉操作员 —— 否则原 owner 记录只存在于
    // *.pre-rebind-* 文件里，没有任何界面会提到它（review P2）。
    if (verdict.rebind_backup) {
      print(`    原 owner 记录备份：${verdict.rebind_backup}（如需恢复请手工改回 owner.json）`);
    }
    if (verdict.message) print(`    ${verdict.message}`);
    return 1;
  }

  print(`  ✓ Relay 登录成功：${verdict.display_name || verdict.email} <${verdict.email}>`);

  if (verdict.takeover) {
    print("  · 已接管本机：归属、relay 凭证、机器身份与网关投影均以本次登录账号为准");
    print(`    原 owner 记录已备份：${verdict.rebind_backup || "(无)"}`);
    print(`    本机身份已换新：${String(verdict.rotated_from || "?").slice(0, 8)} → ${String(ReadIdentity_({ home_dir }).machine_id || "?").slice(0, 8)}`);
    print("    （原机器不受影响；旧身份文件已备份为 *.pre-rebind-*）");
  } else {
    // Machine identity handover (2026-11-23). A copied home carries the previous
    // user's machine-id, which the relay rejects as a global-primary-key conflict
    // ("this machine never shows up in webai"). Probe it under the NEW account and
    // derive a fresh identity if it belongs to someone else. A transient probe
    // failure must not fail the login — the machine client retries on its own.
    // 接管路径已本地轮换过身份，不需要探针。
    try {
      const heal = await HealMachineIdentityForAccount_({
        home_dir, server_url: base, token: result.device_token,
        ...(fetch_impl ? { fetch_impl } : {}),
      });
      if (heal.ok && heal.rotated) {
        print(`  · 本机 machine-id 属于其他账号，已换新身份：${String(heal.rotated_from || "?").slice(0, 8)} → ${heal.machine_id.slice(0, 8)}`);
        print("    （原机器不受影响；旧身份文件已备份为 *.pre-rebind-*）");
      } else if (heal.ok) {
        print(`  · 本机身份：${String(heal.machine_id || "").slice(0, 8)}`);
      } else {
        print(`  ⚠ 本机身份自检未完成（${heal.reason}），服务端将自动重试`);
      }
    } catch (err) {
      print(`  ⚠ 本机身份自检异常：${err?.message || err}`);
    }
  }

  print("");
  // Spec 2026-11-24 §4.1: the credential + machine identity are on disk — tell
  // a running server to register now instead of waiting out its backoff.
  try { await nudge_local_server({ port: process.env.PORT, fetch_impl, print }); } catch {}
  await RunModelSyncWarnOnly_(model_sync, { home_dir, server_url: base, print });
  return 0;
}

/**
 * Login-side model sync (spec §5.5): refresh the codex catalog and the
 * sessionDae CLI model cache after a successful login, warn-only. Login's own
 * exit code is never affected — the projection sync above is the credential
 * contract; this is a convenience refresh.
 *
 * Bounded in WALL CLOCK, not per call: codex discovery probes every candidate
 * and the catalog sync spawns codex twice, so a slow PATH codex could otherwise
 * hold the login prompt for ~2 minutes after "登录成功" and make a successful
 * login look hung. On timeout we report a skip and return — the user can run
 * `sessionDae sync` explicitly.
 */
export const MODEL_SYNC_LOGIN_BUDGET_MS = 60_000;
// Per-codex-call ceiling inside login. The default (20s) is right for the
// explicit `sessionDae sync` command, but login runs up to four codex
// invocations (version probes + template + validation); at 20s each a slow
// binary would burn the whole budget on one call. 8s is generous for
// `codex --version` / `codex debug models` on any real machine.
export const MODEL_SYNC_LOGIN_CODEX_TIMEOUT_MS = 8_000;

async function RunModelSyncWarnOnly_(model_sync, { home_dir, server_url, print }) {
  let timer = null;
  try {
    const budget = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, errors: [`模型同步超过 ${MODEL_SYNC_LOGIN_BUDGET_MS / 1000}s 未完成，已跳过（可运行 sessionDae sync 单独执行）`] }), MODEL_SYNC_LOGIN_BUDGET_MS);
      timer.unref?.();
    });
    const report = await Promise.race([
      model_sync({ home_dir, server_url, codex_timeout_ms: MODEL_SYNC_LOGIN_CODEX_TIMEOUT_MS }),
      budget,
    ]);
    if (report && report.ok !== true) {
      const reason = Array.isArray(report.errors) && report.errors.length > 0
        ? report.errors.join("; ")
        : "unknown error";
      print(`  ⚠ Model sync skipped: ${reason}`);
    }
  } catch (err) {
    print(`  ⚠ Model sync skipped: ${err?.message || err}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Executable guard
// ---------------------------------------------------------------------------

if (
  typeof import.meta.url === "string" &&
  typeof process.argv[1] === "string" &&
  fileURLToPath(import.meta.url) === process.argv[1]
) {
  // Propagate Main()'s return value. Every `return 1` site (unknown command,
  // denied, non-complete, rejected verdict) must reach the shell as a non-zero
  // status — otherwise `canon sync` and a declined login both look successful
  // to `$?`-keying scripts. (Review RED: the guard used to discard it.)
  Main()
    .then((code) => {
      if (typeof code === "number") process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(`sessionDae login: ${err.message}\n`);
      process.exitCode = 1;
    });
}
