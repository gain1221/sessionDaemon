// web/server/services/relay-config-apply.mjs
// Fetch client configs through relay-server using a relay device credential.
//
// 设计:relay-server 端 `relayConfigRoutes.ts` 的 `redactSecrets` 已经用
// 精确 denylist 删掉了 `access_token`/`refresh_token`/`auth_token` 等字段,
// 下发给节点的 items 已经是 redact 过的安全内容。节点侧不再做二次 regex
// 过滤 —— 历史上的 `SECRET_KEY_PATTERN` regex 会误伤 canonical settings.json
// 里的 `env.ANTHROPIC_AUTH_TOKEN`(子串命中 `auth_token`),导致用户登录后
// 拉不到真实 key(`~/.claude/settings.json` 还停在容器预装的 dummy 值)。
//
// 唯一保留的过滤:auth.json。relay-server 端 redact 后 auth.json 的
// access_token/refresh_token 字段被删,内容残缺,写了也没用 → 丢。
//
// 健康检查:settings.json 已健康(存在 + JSON 可解析 +
// env.ANTHROPIC_BASE_URL 在预期集合内(gateway.sessiondae.invalid 为统一投影值,
// litellm 保留为历史别名;自定义网关值经 key 投影写入时同样接受))+
// env.ANTHROPIC_AUTH_TOKEN 非空)时跳过
// 整次 fetch,只在缺/损时才动手 —— 用户诉求"不频繁改 settings.json"。
// 单值时代只认 claude 网关 → key 登录机器(litellm 投影)每次重启/60s 轮询
// 都被误判"不健康"→ 投影被回写覆盖(2026-10-10 事故)。

import { UsesPersonalCodex_ } from "./codex-preference.mjs";
import { ApplyClientConfigs } from "./client-configs-apply.mjs";
import { RELAY_DEVICE_SERVER_URL } from "./relay-device-flow.mjs";
import { ResolveKeyBaseUrl_ } from "./key-auth.mjs";
import { ReloadSettingsEnv } from "../config.mjs";
import { HasRealTableHeader_, StripBom_, TopLevelString_ } from "./codex-toml-edit.mjs";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { homedir } from "node:os";
import { NewThrottledLog_ } from "../utils/net-error-log.mjs";

const FETCH_TIMEOUT_MS = 30_000;
// issue #90: 60s 轮询对稳态状态（settings.json 混合态 / 每跳丢弃同一个
// auth.json 投影项）逐跳 console.warn（一周 1809 + 792 行）纯属重复噪音。
// 按 key 墙钟限频聚合；状态变更的第一次仍会立刻可见。
const net_warn_ = NewThrottledLog_();
const CLAUDE_SUBDIR = ".claude";
const SETTINGS_FILENAME = "settings.json";

// 预期 ANTHROPIC_BASE_URL 集合:relay 投影写入的 bifrost 网关、历史 litellm 别名
// (同一台机器,DNS 不切),或 key 登录投影写入的网关值(key-settings-projection。
// litellm 成员跟 key-auth 的 ResolveKeyBaseUrl_ 单源(显式 base_url >
// SESSIONDAE_LITELLM_BASE_URL env 覆盖 > 默认 gateway.sessiondae.invalid)—— 门必须接受
// 投影能合法写入的任何 base_url,硬编码默认值的门会让自定义网关值的机器复现
// 2026-10-10 事故(误判"不健康"→ 投影被回写覆盖)(MR !266 评审 YELLOW 1)。
// 每次调用时求值(env 进程内可变,测试需要);轮询频率 60s,开销可忽略。
// 2026-11-16 起投影值 = bifrost;litellm 作为别名保留在集合里,存量机器不误判;Set 结构保留是为了自定义网关
// (SESSIONDAE_LITELLM_BASE_URL 覆盖机器 = {litellm, custom} 双成员,!266 教训不变)。
export const DEFAULT_ANTHROPIC_BASE_URL = "https://gateway.sessiondae.invalid";
export function ExpectedAnthropicBaseUrls_() {
  // bifrost (current canonical projection), litellm (legacy alias — the DNS
  // still resolves to the same gateway, existing installs keep working), and
  // the key-projection value. A membership test, never a single literal.
  // litellm 是明确列出的历史别名（不是 ResolveKeyBaseUrl_ 的默认值），
  // 确保拼错 SESSIONDAE_LITELLM_BASE_URL 也不会把老机器的合法值判成不健康。
  return new Set([DEFAULT_ANTHROPIC_BASE_URL, "https://litellm.sessiondae.invalid", ResolveKeyBaseUrl_()]);
}
export function IsExpectedAnthropicBaseUrl_(url) {
  return typeof url === "string" && ExpectedAnthropicBaseUrls_().has(url);
}

/**
 * 本司网关 host（预期集合 + 历史网关），与 `endpoint-converge.mjs` 的
 * `GATEWAY_HOSTS` 同值。
 *
 * 两个模块互相 import 会形成 TDZ 环（endpoint-converge 顶层就要读本模块的
 * `DEFAULT_ANTHROPIC_BASE_URL` 拼 `CODEX_API_BASE`），所以这里独立声明，
 * 由 `relay-config-apply.test.mjs` 结构钉住两边一致。
 */
export const GATEWAY_HOSTS_ = Object.freeze([
  "gateway.sessiondae.invalid",
  "litellm.sessiondae.invalid",
  "legacy-gateway.sessiondae.invalid",
]);

/** @returns {string} URL 的小写 host（去端口）；解析不出 ⇒ "" */
function HostOf_(url) {
  if (typeof url !== "string") return "";
  const m = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/?#]+)/.exec(url);
  if (!m) return "";
  return m[1].replace(/:\d+$/, "").toLowerCase();
}

/**
 * 用户自有端点：非空字符串，且既不在预期网关集合里、host 也不是本司网关。
 *
 * 用途（spec 2026-12-15 §2.6）：健康门过去只认预期网关集合 ⇒ 用户自定义端点
 * 永远「不健康」⇒ 每 60s 空拉一次投影，且 `env.ANTHROPIC_BASE_URL` 在
 * SERVER_OVERRIDE_KEYS 里 ⇒ 用户自己的端点被覆盖 —— 与 endpoint-converge
 * 「尊重用户选择」策略相反。
 *
 * host 匹配（而非逐字）覆盖带路径 / 端口 / 尾斜杠的历史网关写法；逐字集合匹配
 * 则保住 `SESSIONDAE_LITELLM_BASE_URL` 覆盖出的网关值（投影能合法写入的值）。
 *
 * @param {unknown} url
 * @returns {boolean}
 */
export function IsUserOwnedEndpoint_(url) {
  if (typeof url !== "string" || url.trim() === "") return false;
  if (IsExpectedAnthropicBaseUrl_(url)) return false;
  const host = HostOf_(url);
  return host === "" || !GATEWAY_HOSTS_.includes(host);
}

function DefaultFetch_() { return globalThis.fetch; }

/**
 * target_path 是 auth.json(顶层或任意子路径)→ 丢。
 * relay-server 端 redact 后 auth.json 的 token 字段被删,内容残缺。
 */
function IsAuthJson_(item) {
  if (!item || typeof item !== "object") return true;
  const t = typeof item.target_path === "string" ? item.target_path : "";
  return t === "auth.json" || t.endsWith("/auth.json");
}

function FilterAuthJsonItems_(items) {
  const out = [];
  for (const item of items || []) {
    if (IsAuthJson_(item)) {
      net_warn_.Warn_("dropping_auth_json", "[relay-config-apply] dropping auth.json (relay channel doesn't write key files)");
      continue;
    }
    out.push(item);
  }
  return out;
}

/**
 * 检查 ~/.claude/settings.json 是否健康:存在 + 可解析 + env.ANTHROPIC_BASE_URL
 * 是「预期网关」**或**「用户自有端点」+ ANTHROPIC_AUTH_TOKEN 非空。
 * 语义跟 canon 直连 sync 的 IsSyncedStateValid_ 一致,但 inline 在
 * relay 通道内 —— relay 通道自己决定是否 fetch,不依赖 canon 直连 sync
 * 的 marker file。
 *
 * 2026-12-15 §2.6：用户自有端点也算健康。旧门只认预期网关集合 ⇒ 自定义端点
 * 机器每 60s 空拉一次投影并把用户的端点覆盖掉。
 */
const CODEX_PROVIDER_ID = "sessionDae";

/**
 * Codex 的 provider 接线(2026-11-18 / issue #71):relay 总会投影
 * ~/.codex/config.toml 的 provider 骨架(不含 key),所以「settings.json
 * 健康」不再等于「这台机器什么都不缺」。健康门必须是「claude 健康 且 codex
 * 已接线」:
 *   - 已有任意 [model_providers.*] 表 → 健康（用户自己的 provider 也算，apply 不会碰）；
 *   - model_provider 指向别的 id → 健康（尊重用户选择，apply 会 skip）；
 *   - 只有裸 model_provider = "sessionDae"（骨架缺表）或完全没有 → 不健康，
 *     触发 fetch + apply，由 ApplyClientConfigs 的 additive 插入补上表。
 * 只查「文件存在」会把缺表的存量机器永远挡在修复之外（#71）。
 */
function HasCodexProviderWiring_(home_dir) {
  if (UsesPersonalCodex_(home_dir)) return true;
  const path = join(home_dir || homedir(), ".codex", "config.toml");
  if (!existsSync(path)) return false;
  let body;
  try {
    body = StripBom_(readFileSync(path, "latin1")).body;
  } catch {
    return false;
  }
  if (HasRealTableHeader_(body, (key) => key.startsWith("model_providers."))) return true;
  const mp = TopLevelString_(body, "model_provider");
  return mp !== null && mp !== "" && mp !== CODEX_PROVIDER_ID;
}

function IsSettingsHealthy_(home_dir) {
  const settings_path = join(home_dir || homedir(), CLAUDE_SUBDIR, SETTINGS_FILENAME);
  if (!existsSync(settings_path)) return false;
  let content;
  try {
    content = readFileSync(settings_path, "utf8");
  } catch {
    return false;
  }
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    return false;
  }
  const env = parsed && typeof parsed === "object" ? parsed.env : null;
  if (!env || typeof env !== "object") return false;
  const base_url = env.ANTHROPIC_BASE_URL;
  if (!IsExpectedAnthropicBaseUrl_(base_url) && !IsUserOwnedEndpoint_(base_url)) return false;
  const tok = env.ANTHROPIC_AUTH_TOKEN;
  if (typeof tok !== "string" || tok.trim() === "") return false;
  return true;
}

/**
 * First-login detection (R2, spec §4.2/§6.5): relay channel's OWN credential
 * file (~/.sessionDae/relay-device.json) is absent. Key-credential
 * presence does NOT make a relay login a "re-login" — it is a channel
 * switch, and later-login-wins (spec §4.2: relay projection overwrites key
 * projection values) requires first_login semantics. A token-expired relay
 * re-login keeps relay-device.json on disk -> idempotent gap-fill. Callers
 * that persist the credential before applying MUST capture this BEFORE
 * their store.Write() (which creates relay-device.json and would flip this
 * to false for every subsequent call).
 */
export function IsFirstLogin_(home_dir) {
  const hd = home_dir || homedir();
  return !existsSync(join(hd, ".sessionDae", "relay-device.json"));
}

/**
 * @typedef {Object} ApplyReport
 * @property {string[]} written
 * @property {string[]} unchanged
 * @property {string[]} backed_up
 * @property {Array<{target: string, error: string}>} errors
 * @property {string} [skipped] - skip 原因(如 "settings_healthy")
 */

/**
 * Fetch relay client-configs and apply per client (claude-code → ~/.claude/,
 * codex → ~/.codex/, routed by ClientRoot_ in client-configs-apply.mjs).
 *
 * settings.json 健康(home_dir 下 settings.json 存在 + 字段正确)且未带 force 时
 * 跳过整次 fetch —— 不发网络请求,不调 ApplyClientConfigs(poller 仍不带 force
 * 调用,现状不变)。force:true = 登录即权威写(issue #8):健康门是"修复缺/损"
 * 的门,登录完成的投影写必须绕过它 —— MR !266 双 URL 门收窄后,poller 的
 * 收敛路径已死,relay 重登录是唯一能把 key 投影(litellm)盖回 canon 值的路径。
 *
 * mode (R2):'first_login' = 首登投影(深合并 server-on-top,唯一允许整文件
 * 覆盖的路径);'idempotent_gap_fill' = 幂等补缺(只补缺失/空键,绝不整文件
 * 覆盖)。mode 未传时按凭证文件自动判定(双凭证文件不存在 = first_login)
 * —— poller 走这条(凭证已存在 → 幂等);登录完成路径必须在自己的
 * store.Write() 之前显式传 mode(写凭证后再判定会恒为 idempotent)。
 *
 * apply 写过 settings.json 后调 `ReloadSettingsEnv` 让 web server process.env
 * 跟着更新,新 spawn 的 PTY 继承新 token(`MaybeSyncCanonConfigs` 在 canon
 * 直连 sync 时也做同样的事)。不加这一步,settings.json 文件对了但
 * process.env 还是 dummy → PTY 继承 dummy → sessionDae 仍 401。
 *
 * @param {{home_dir?: string, server_url?: string, token?: string, fetch_impl?: Function, force?: boolean, mode?: 'first_login' | 'idempotent_gap_fill'}} opts
 * @returns {Promise<ApplyReport>}
 */
export async function FetchAndApplyRelayConfigs({ home_dir, server_url, token, fetch_impl, force, mode } = {}) {
  const hd = home_dir || homedir();
  if (!force && IsSettingsHealthy_(hd) && HasCodexProviderWiring_(hd)) {
    return { written: [], unchanged: [], backed_up: [], errors: [], skipped: "settings_healthy" };
  }
  if (!token) {
    return { written: [], unchanged: [], backed_up: [], errors: [{ target: "*", error: "no token" }] };
  }
  // 写前首登判定(home 目录下双凭证文件 existsSync,双不存在 = first_login)。
  // 登录完成路径已显式传 mode(在自己 store.Write() 之前捕获),不会走到这里;
  // 未传 mode 的调用方(poller)凭证必然已存在 → idempotent_gap_fill。
  let mode_ = mode;
  if (mode_ === undefined) {
    mode_ = IsFirstLogin_(hd) ? "first_login" : "idempotent_gap_fill";
  }
  const fetch_ = fetch_impl || DefaultFetch_();
  const base = (server_url || RELAY_DEVICE_SERVER_URL).replace(/\/+$/, "");
  const resp = await fetch_(`${base}/v1/relay/client-configs`, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!resp.ok) {
    let text = "";
    try { text = await resp.text(); } catch {}
    return { written: [], unchanged: [], backed_up: [], errors: [{ target: "*", error: `${resp.status} ${text}` }] };
  }
  const data = await resp.json();
  const items = FilterAuthJsonItems_(Array.isArray(data?.items) ? data.items : []);
  const result = await ApplyClientConfigs({ items, home_dir: hd, mode: mode_ });
  // spec §7.5 (mixed state): an idempotent apply that leaves settings.json's
  // BASE_URL pointing anywhere other than the relay/canon gateway = the
  // projection was deliberately NOT converged (third-party or key projection
  // kept, 分支 ③ 尊重本地合法值). Flag + warn so "login did nothing" is
  // explainable; the convergence route is logout (deletes relay-device.json)
  // -> re-login -> first_login projection. The flag is report-shaped so tests
  // pin the boundary structurally.
  if (mode_ === "idempotent_gap_fill") {
    let base_url_after = null;
    try {
      const parsed_after = JSON.parse(readFileSync(join(hd, CLAUDE_SUBDIR, SETTINGS_FILENAME), "utf8"));
      base_url_after = parsed_after?.env?.ANTHROPIC_BASE_URL;
    } catch { /* unreadable/unparseable -> no mixed-state verdict */ }
    // "Mixed" = the on-disk base URL differs from what the server just
    // projected in THIS response (not from a global allowlist): a machine that
    // kept a custom key gateway is mixed even though that gateway is legal.
    const projected_base_url = (() => {
      try {
        const settings_item = items.find((it) => basename(it.target_path) === SETTINGS_FILENAME && it.format === "json");
        const parsed = settings_item ? JSON.parse(settings_item.content) : null;
        const v = parsed?.env?.ANTHROPIC_BASE_URL;
        return typeof v === "string" && v ? v : null;
      } catch { return null; }
    })();
    if (typeof base_url_after === "string" && projected_base_url && base_url_after !== projected_base_url) {
      result.mixed_state = true;
      // 2026-12-15 §2.6：用户自有端点连 first_login 也不再被投影覆盖，所以
      // 「logout 再 login」对用户自有端点已经收敛不了 —— 提示必须如实。
      const user_owned = IsUserOwnedEndpoint_(base_url_after);
      net_warn_.Warn_("mixed_state", user_owned
        ? `[relay-config-apply] settings.json points at ${base_url_after}, which is not a company gateway — kept as the user's own endpoint (relay never overwrites it); to use the relay projection, set env.ANTHROPIC_BASE_URL to the company gateway yourself`
        : `[relay-config-apply] settings.json still points at ${base_url_after} (kept by idempotent re-login); to converge to the relay projection: logout, then login again`,
      );
    }
  }
  // apply 写过 settings.json → reload web server process.env,让新 PTY 继承新 token。
  // ReloadSettingsEnv 是幂等的(只在 process.env[key] != str_val 时覆盖)。
  const settings_path = join(hd, CLAUDE_SUBDIR, SETTINGS_FILENAME);
  if (result.written.some((p) => p === settings_path)) {
    ReloadSettingsEnv(settings_path);
  }
  return result;
}

export const _Internal = {
  IsAuthJson_,
  FilterAuthJsonItems_,
  IsSettingsHealthy_,
  IsFirstLogin_,
  DEFAULT_ANTHROPIC_BASE_URL,
  ExpectedAnthropicBaseUrls_,
  IsExpectedAnthropicBaseUrl_,
  IsUserOwnedEndpoint_,
  GATEWAY_HOSTS_,
};
