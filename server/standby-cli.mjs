#!/usr/bin/env node
// sessionDae/server/standby-cli.mjs
//
// Standby（智能伙伴）本机 CLI 入口：init / reset-token / pair / set-owner / egress 子命令（经 cli-requests/ 投递给运行中的服务在 agent 锁内应用）。
//
// （shebang 必须位于第 1 行：node 直接执行本文件时第 1 行之后出现的 `#!` 是语法错误。）

// web/server/standby-cli.mjs
//
// 本机命令行入口（设计 §4.15）：建 agent、重置主人令牌、换主人都只走这里。
// 服务在跑时命令不直接写日志 —— 落 cli-requests/ 投递，由服务在 agent 锁内应用。
//
//   node server/standby-cli.mjs init        --agent <name> --config <path|json>
//   node server/standby-cli.mjs reset-token --agent <name>
//   node server/standby-cli.mjs pair        --agent <name> [--url <sessionDae web 地址>]
//   node server/standby-cli.mjs set-owner   --agent <name> --email <email> [--external-id <id>]
//   node server/standby-cli.mjs egress      --agent <name> --projects <repo=group/project,...> [--base-url <origin>] [--force]   (token on stdin)
//
// 状态根与服务器一致：SESSIONDAE_WEB_DATA_DIR 优先，否则 <home>/.sessionDae（<data_dir>/standby/<agent>）。

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

import { StandbyConfig, AgentPaths } from "./services/standby-paths.mjs";
import { CliInit, CliResetToken, CliSetEgress, CliSetOwner, EgressTarget, ReadCliDeliveries, StandbyConfigError } from "./services/standby-cli.mjs";
import { CreateGitlabClient } from "./services/standby-gitlab.mjs";
import { VerifyBotDedication } from "./services/standby-outbound.mjs";
import { BuildRuntimeRoots } from "./services/runtime-roots.mjs";
import { ReadOwnerTokenHash } from "./services/standby-auth.mjs";

const USAGE = `usage: standby-cli <command> --agent <name> [options]

commands:
  init        --agent <name> --config <path|json>    建 agent；主人令牌只打印一次
  reset-token --agent <name>                         重置主人令牌；新令牌只打印一次
  pair        --agent <name> [--url <地址>]           一键配对：换一枚新令牌并打印配对链接（旧配对失效）
  set-owner   --agent <name> --email <email> [--external-id <id>]
  egress      --agent <name> --projects <repo=group/project,...> [--base-url <origin>] [--token-secret <name>] [--force]
              以你的名义推分支、开 Draft MR 的出口（M2）。个人访问令牌（api 权限）从标准输入读入，
              存 secrets/（0600），不进命令行参数和日志；不给令牌则只改项目映射。
              已有令牌时，新令牌先经 GitLab 确认（有效、带 api 权限）才覆盖；确认失败则保留原令牌并以 1 退出，
              --force 跳过确认直接覆盖。
`;

// Flags that stand alone (no value follows them).
const BOOLEAN_FLAGS = new Set(["force"]);

// The whole of stdin when something is piped or pasted; null at once when stdin is a terminal nobody types into
// would block forever — so a TTY gets a prompt and reads one line.
async function ReadStdin_({ timeout_ms = 30_000 } = {}) {
  const stdin = process.stdin;
  stdin.setEncoding("utf8");
  if (stdin.isTTY && typeof stdin.setRawMode === "function") {
    return ReadTtySecret_(stdin);
  }
  // Piped: the whole of it — bounded, so a stdin nobody closes cannot hang the command. A read that is cut off (the
  // timeout, an error, more than READ_STDIN_MAX_BYTES) is NO token, never the part that arrived (review 810 #19):
  // half a token used to be stored as if it were the whole one, and every delivery was refused until the file
  // changed.
  return await new Promise((resolve) => {
    let text = "";
    let over = false;
    const finish = (value) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      stdin.pause();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeout_ms);
    stdin.on("data", (c) => {
      if (over) return;
      text += c;
      if (text.length > READ_STDIN_MAX_BYTES) finish(null);
    });
    stdin.on("end", () => finish(over ? null : text));
    stdin.on("error", () => finish(null));
  });
}

// More than any token or config JSON read from a pipe: past it the read is cut off as no token (a wrong pipe).
const READ_STDIN_MAX_BYTES = 16 * 1024;

// A terminal: read one secret WITHOUT echo (review fix: the pasted token was shown on screen). Raw mode hands
// the control keys over as typed characters, so each gets its meaning here — Enter, or Ctrl-D (the key an
// operator presses after a paste; the piped form ends on the same key's EOF), ends the read with what was
// typed; Ctrl-C ends it with nothing; Backspace erases; every other control character is no part of a token
// and is ignored. Before the fix Ctrl-D (\u0004) was appended to the token (review fix, MR !810 #60): the
// control character went into secrets/ with it, and every later push and API call failed as unauthorized
// while the command still said the token was saved.
//
// Escape sequences are dropped whole (MR !810 review #49): in raw mode a key the terminal cannot send as one
// byte arrives as ESC plus a few characters, and only the ESC was being dropped — an arrow key pressed around
// the paste left its "[A" in the token, which went into secrets/ as part of it. A sequence is ESC followed by
// one character (an Alt-key), ESC O (or another intermediate character) plus one more (a function key in
// application mode), or ESC [ then parameters (digits, ";") and a final letter or "~" (arrow keys, Home,
// F-keys). It is kept apart from the text across chunks, since a sequence may arrive in two.
// A control key pressed while a sequence is unfinished is that key (Enter still ends the read — nothing that
// was pasted can leave it stuck), and an ESC with nothing following it is dropped after `escape_ms`, the way a
// terminal tells a lone ESC from the start of a sequence. Exported for its test; `write` is the prompt's output.
export function ReadTtySecret_(stdin, {
  write = (s) => process.stderr.write(s),
  escape_ms = 100,
  set_timer = setTimeout,
  clear_timer = clearTimeout,
} = {}) {
  write("粘贴个人访问令牌后回车或按 Ctrl-D（不会显示）：");
  stdin.setRawMode(true);
  stdin.resume();
  return new Promise((resolve) => {
    let text = "";
    let seq = null; // the escape sequence being read: "esc" (ESC seen) | "csi" (ESC [ seen) | "ss3" (ESC O seen)
    let esc_timer = null;
    const end_seq = () => {
      seq = null;
      if (esc_timer != null) {
        clear_timer(esc_timer);
        esc_timer = null;
      }
    };
    const done = (v) => {
      end_seq();
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", on_data);
      write("\n");
      resolve(v);
    };
    const on_data = (d) => {
      for (const ch of String(d)) {
        if (ch === "\u001b") { // the start of an escape sequence (also when one is still unfinished)
          end_seq();
          seq = "esc";
          esc_timer = set_timer(() => { seq = null; esc_timer = null; }, escape_ms);
          continue;
        }
        if (seq != null) {
          if (seq === "esc") {
            if (ch === "[") { // CSI: parameters, then a letter or "~"
              seq = "csi";
              clear_timer(esc_timer);
              esc_timer = null;
              continue;
            }
            if ((ch >= " " && ch <= "/") || ch === "O" || ch === "N") { // ESC O P (F1 in application mode), ESC N x: one more character ends it
              seq = "ss3";
              clear_timer(esc_timer);
              esc_timer = null;
              continue;
            }
            end_seq();
            if (ch >= " ") continue; // ESC + one character: an Alt-key — not text
            // A control key after a lone ESC is that key (fall through).
          } else if (seq === "ss3") {
            end_seq();
            if (ch >= "0") continue; // the sequence's last character
            // else a control key: that key (fall through)
          } else if (ch >= "@" && ch <= "~") { // CSI's final byte: ESC [ A (an arrow key), ESC [ 15~ (F5)
            end_seq();
            continue;
          } else if (ch >= " ") {
            continue; // parameter and intermediate bytes: ESC [ 1 ; 5 A
          } else {
            end_seq(); // a control key inside an unfinished sequence is that key (fall through)
          }
        }
        if (ch === "\r" || ch === "\n" || ch === "\u0004") return done(text); // Enter / Ctrl-D: the token typed so far
        if (ch === "\u0003") return done(null); // Ctrl-C: no token
        if (ch === "\u007f" || ch === "\b") text = text.slice(0, -1);
        else if (ch > "\u001f") text += ch; // the C0 controls are no part of a token (a tab)
      }
    };
    stdin.on("data", on_data);
  });
}

function ParseArgs_(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("--")) throw new StandbyConfigError(`unexpected argument: ${JSON.stringify(a)}`);
    const key = a.slice(2);
    if (BOOLEAN_FLAGS.has(key)) {
      flags[key] = true;
      continue;
    }
    const val = rest[i + 1];
    if (val == null || val.startsWith("--")) throw new StandbyConfigError(`--${key} needs a value`);
    flags[key] = val;
    i += 1;
  }
  return { command, flags };
}

// --config accepts a file path or an inline JSON object (the operator's choice; never a shell-expanded blob
// we would have to quote around).
function ReadConfig_(spec) {
  const text = spec.trim().startsWith("{") ? spec : readFileSync(resolve(spec), "utf8");
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new StandbyConfigError(`the config is not valid JSON: ${e.message}`);
  }
  if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new StandbyConfigError("the config must be a JSON object");
  }
  return parsed;
}

// The one-click pairing link (personal-assistant M1): the page reads `#standby-pair=<agent>:<token>`, strips
// it from the address bar at once, checks it (GET /whoami) and keeps it as this browser's pairing. The token
// rides the FRAGMENT — a browser never sends it in a request, so no server or proxy log ever sees it. The
// base is where the operator opens sessionDae web; the default guesses this machine's port (PORT /
// SESSIONDAE_WEB_PORT, else 3000), --url overrides it (another port, a /node/<id>/ page on webai).
export function PairLink(base, agent, token) {
  const b = String(base).replace(/#.*$/, "").replace(/\/+$/, "");
  return `${b}/#standby-pair=${encodeURIComponent(agent)}:${encodeURIComponent(token)}`;
}

/**
 * 当前运行实例的端口（桌面启动器锁 → 上次桌面端口 → server-port 回退文件），读不到返回 0。
 * 桌面壳体每次启动可能选不同端口，配对的 origin 跟随端口；读一下这些文件，不带 --url 也能打印正确地址。
 */
export function ReadRunningPort_({ data_dir = null, home_dir = homedir() } = {}) {
  const dirs = [];
  if (data_dir) dirs.push(resolve(data_dir));
  const default_dir = resolve(home_dir || homedir(), ".sessionDae");
  if (!dirs.includes(default_dir)) dirs.push(default_dir);
  for (const d of dirs) {
    try {
      const lock = JSON.parse(readFileSync(resolve(d, "desktop-launcher.lock"), "utf8"));
      const p = Number(lock?.port);
      if (Number.isInteger(p) && p > 0 && p < 65536) return p;
    } catch { /* try next source */ }
  }
  for (const d of dirs) {
    try {
      const p = Number.parseInt(readFileSync(resolve(d, "desktop-port"), "utf8").trim(), 10);
      if (Number.isInteger(p) && p > 0 && p < 65536) return p;
    } catch { /* try next source */ }
  }
  for (const d of dirs) {
    try {
      const obj = JSON.parse(readFileSync(resolve(d, "server-port"), "utf8"));
      const p = Number(obj?.port);
      if (Number.isInteger(p) && p > 0 && p < 65536) return p;
    } catch { /* try next source */ }
  }
  return 0;
}

// Port order: SESSIONDAE_WEB_PORT → PORT (what the installer / caller used) → the running instance's actual
// port (desktop launcher lock / desktop-port / server-port) → install default for this machine: a container
// (/.dockerenv) installs on 8890, elsewhere the server's 3000. --url always wins.
export function DefaultBase_(env, { is_container = existsSync("/.dockerenv"), data_dir = null, home_dir = homedir() } = {}) {
  const explicit = env.SESSIONDAE_WEB_PORT || env.PORT;
  if (explicit) return `http://127.0.0.1:${explicit}`;
  const running = ReadRunningPort_({ data_dir, home_dir });
  const port = running || (is_container ? "8890" : "3000");
  return `http://127.0.0.1:${port}`;
}

// While the service runs, the CLI only DROPS a delivery; the service applies it on its next tick (§4.3), and
// until then the server still holds the previous hash — a link opened in that window reads as stale (the
// first trial run hit exactly that). So a delivered token is printed as a link only once the service has
// recorded it: poll the stored hash (the file is the truth, read per request) up to a bound; past it, say so.
// The delivery file is watched too (M1 review P2-4): the service removes it once handled, so "file gone, hash
// unchanged" is a refusal (the service logs why) — answered at once, never by waiting out the bound.
// Returns "applied" | "refused" | "timeout".
async function WaitTokenApplied_(paths, token, delivery_id, { wait_ms, poll_ms, sleep }) {
  const want = createHash("sha256").update(token).digest("hex");
  const pending = () => {
    try {
      return ReadCliDeliveries(paths).some((d) => d.id === delivery_id);
    } catch {
      return true; // unreadable: assume still pending, the bound still applies
    }
  };
  const t0 = Date.now();
  for (;;) {
    if (ReadOwnerTokenHash(paths) === want) return "applied";
    // The service writes the hash BEFORE it removes the file, so a gone file is re-checked once against it.
    if (delivery_id != null && !pending()) return ReadOwnerTokenHash(paths) === want ? "applied" : "refused";
    if (Date.now() - t0 >= wait_ms) return "timeout";
    await sleep(poll_ms);
  }
}

// One GitLab call with a token exactly as it would be stored: the token's own record, or the reason GitLab
// refused it. The reason is the client's message (a status and a path), cut to a line, with the token itself
// struck out should a message ever carry it — the reason goes to the operator's terminal.
async function CheckToken_(make_gitlab_client, { base_url, token }) {
  try {
    const client = (make_gitlab_client ?? CreateGitlabClient)({ base_url, token });
    return { ok: true, self: await client.TokenSelf() };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e).split(token).join("[token]").slice(0, 200) };
  }
}

// The pairing block for a fresh token: immediately on the direct path, after the service applied it on the
// delivery path (or with a warning when it did not within the bound — the token still becomes valid then).
async function PairingAfterApply_(out, err, r, { base, agent, paths, wait }) {
  if (r.via === "delivery") {
    out("服务正在运行：等它应用新令牌…");
    const outcome = await WaitTokenApplied_(paths, r.token, r.delivery?.id ?? null, wait);
    if (outcome === "refused") {
      // No link, no token: neither would ever work. Exit non-zero with the reason's whereabouts.
      throw new StandbyConfigError("服务拒绝了这次请求（原因见服务日志里的 [standby] 行），令牌没有生效");
    }
    if (outcome === "timeout") {
      err(`warning: 服务在 ${Math.round(wait.wait_ms / 1000)} 秒内没有应用新令牌（服务是否卡住？）；应用之后下面的链接和令牌才生效。`);
    }
  }
  PrintPairing_(out, base, agent, r.token);
}

// Prints the link block ABOVE the token: the token stays the last line (scripts read it from there).
function PrintPairing_(out, base, agent, token) {
  out("一键配对（在浏览器里打开一次即可，链接里的令牌不会发给服务器）：");
  out(`  ${PairLink(base, agent, token)}`);
  out("  （地址或端口不对：把 # 及后面整段接到你平时打开的 sessionDae 地址后面）");
}

export async function RunStandbyCli({
  argv = process.argv.slice(2),
  env = process.env,
  home_dir = homedir(),
  out = (s) => console.log(s),
  err = (s) => console.error(s),
  verify_bot = null,
  // The delivery wait (see WaitTokenApplied_): the service ticks well inside this; tests shrink it.
  delivery_wait_ms = 90_000,
  delivery_poll_ms = 250,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  is_container = existsSync("/.dockerenv"),
  // egress (M2.3): the token arrives on stdin — piped (`cat token | …`) or pasted, then Enter or Ctrl-D. Never argv.
  read_stdin = ReadStdin_,
  make_gitlab_client = null,
} = {}) {
  try {
    const { command, flags } = ParseArgs_(argv);
    if (command == null || command === "help" || command === "--help" || command === "-h") {
      out(USAGE);
      return 0;
    }
    if (flags.agent == null || flags.agent === "") throw new StandbyConfigError("--agent is required");
    const agent = flags.agent;
    const roots = BuildRuntimeRoots({ home_dir, env });
    const cfg = StandbyConfig(env, roots.data_dir);
    const base = typeof flags.url === "string" && flags.url !== ""
      ? flags.url
      : DefaultBase_(env, { is_container, data_dir: roots.data_dir, home_dir });
    const pairing = { base, agent, paths: AgentPaths(cfg, agent), wait: { wait_ms: delivery_wait_ms, poll_ms: delivery_poll_ms, sleep } };
    if (command === "init") {
      if (flags.config == null) throw new StandbyConfigError("init needs --config <path|json>");
      const r = await CliInit(cfg, {
        agent,
        config: ReadConfig_(flags.config),
        // §4.9: 建 agent 时也按令牌查一次「我是谁」——PUT /config 只守得住改配置那一半,
        // 拿某人的个人令牌建 agent 才是绕过专用机器人规则的入口。
        verify_bot: verify_bot ?? ((validated) => VerifyBotDedication({ agent: validated, paths: AgentPaths(cfg, agent) })),
      });
      out(r.via === "direct" ? `agent ${agent} created (direct).` : `agent ${agent}: 已交给运行中的服务创建（delivery）。`);
      await PairingAfterApply_(out, err, r, pairing);
      out("owner token (shown once):");
      out(r.token);
      return 0;
    }
    // `pair` IS a reset-token (review fix, MR !810 #61: the two command bodies were the same sequence written
    // twice): the stored credential is a hash — the token it came from cannot be printed again, so a pairing
    // link needs a fresh token, which is the same rotation, said out loud. One body for both: rotate, wait for
    // the service to apply it, print the link above the token (the token stays the last line — scripts read
    // it from there).
    if (command === "reset-token" || command === "pair") {
      const r = CliResetToken(cfg, { agent });
      out(command === "pair"
        ? `agent ${agent}: 新的主人令牌已生成（${r.via}）；之前配对过的浏览器需要重新配对。`
        : `agent ${agent}: owner token reset (${r.via}).`);
      await PairingAfterApply_(out, err, r, pairing);
      out("new token (shown once):");
      out(r.token);
      return 0;
    }
    if (command === "egress") {
      if (flags.projects == null || flags.projects === "") throw new StandbyConfigError("egress needs --projects <repo=group/project,...>");
      const projects = {};
      for (const pair of flags.projects.split(",")) {
        const [repo, project] = pair.split("=").map((x) => (x ?? "").trim());
        if (!repo || !project) throw new StandbyConfigError(`--projects entry ${JSON.stringify(pair)} must be repo=group/project`);
        projects[repo] = project;
      }
      // Where this command's token goes and which GitLab it is checked against — known (and refused, for an
      // agent that was never initialized or a repo outside the whitelist) before anything is read from stdin.
      const target = EgressTarget(cfg, { agent, projects, ...(flags["token-secret"] ? { token_secret: flags["token-secret"] } : {}), ...(flags["base-url"] ? { base_url: flags["base-url"] } : {}) });
      const token = typeof read_stdin === "function" ? (await read_stdin())?.trim() || null : null;
      // A token pasted over a working one is confirmed with GitLab BEFORE the file is replaced (MR !810 review
      // #50): a mistyped, revoked or api-less token used to be stored first and reported after, and every
      // delivery from then on was refused with the good token gone. --force stores it unconfirmed, as before.
      let self = null;
      if (token != null && flags.force !== true && existsSync(target.token_file)) {
        const checked = await CheckToken_(make_gitlab_client, { base_url: target.base_url, token });
        // Confirmed = GitLab answers for it AND it can do the egress's work: a token without the api scope
        // would be stored in place of one that can, and every issue and MR request fail from then on.
        const refused = !checked.ok
          ? checked.reason
          : !checked.self.scopes.includes("api")
            ? `it has no api scope (${checked.self.scopes.join(",") || "none"}) — it cannot open issues or merge requests`
            : null;
        if (refused != null) {
          err(`error: the token was NOT saved — GitLab did not confirm the new one (${refused}), so the token already in ${target.token_file} is kept`);
          err("check the token (not revoked or expired, and with the api scope), or re-run with --force to store it without confirmation");
          return 1;
        }
        self = checked.self;
      }
      const r = CliSetEgress(cfg, { agent, projects, token, ...(flags["token-secret"] ? { token_secret: flags["token-secret"] } : {}), ...(flags["base-url"] ? { base_url: flags["base-url"] } : {}) });
      out(`agent ${agent}: egress set (${r.via}) — ${Object.entries(projects).map(([k, v]) => `${k} → ${v}`).join(", ")}`);
      if (token == null) {
        out("没有从标准输入读到令牌：只改了项目映射（令牌文件保持原样）。");
        return 0;
      }
      // The token's own record — never the token itself. A token stored unconfirmed (no earlier file, or
      // --force) is checked after the fact: a refusal is a warning, the token IS saved (review #51).
      if (self == null) {
        const checked = await CheckToken_(make_gitlab_client, { base_url: r.base_url, token });
        if (!checked.ok) err(`warning: the token was saved but GitLab did not confirm it: ${checked.reason}`);
        self = checked.self ?? null;
      }
      if (self != null) {
        out(`token: ${self.name ?? "?"} · scopes ${self.scopes.join(",") || "?"} · expires ${self.expires_at ?? "never"}`);
        if (!self.scopes.includes("api")) err("warning: the token has no api scope — the egress cannot open issues or MRs");
        if (self.expires_at != null && Date.parse(self.expires_at) - Date.now() < 7 * 24 * 3600 * 1000) err(`warning: the token expires on ${self.expires_at} — renew it soon`);
      }
      return 0;
    }
    if (command === "set-owner") {
      if (flags.email == null || flags.email === "") throw new StandbyConfigError("set-owner needs --email");
      const external_id = flags["external-id"] != null ? Number(flags["external-id"]) : null;
      if (flags["external-id"] != null && (!Number.isInteger(external_id) || external_id <= 0)) {
        throw new StandbyConfigError("--external-id must be a positive integer");
      }
      const r = CliSetOwner(cfg, { agent, email: flags.email, external_id });
      out(`agent ${agent}: owner changed to ${flags.email} (${r.via})`);
      return 0;
    }
    throw new StandbyConfigError(`unknown command: ${JSON.stringify(command)}`);
  } catch (e) {
    err(`error: ${e?.message ?? e}`);
    return 1;
  }
}

if (process.argv[1] != null && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // RunStandbyCli is async: the exit code is its RESOLVED number. Assigning the promise itself throws on
  // Node 22 (ERR_INVALID_ARG_TYPE) after the command already ran — a successful init then exits non-zero.
  process.exitCode = await RunStandbyCli();
}