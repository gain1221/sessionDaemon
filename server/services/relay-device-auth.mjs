// web/server/services/relay-device-auth.mjs
// Singleflight relay device-token ensure/rebind helpers.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { KeyCredentialStore } from "./key-credential-store.mjs";
import { RelayDeviceCredentialStore } from "./relay-device-credential-store.mjs";
import { ReadIdentity_, RotateIdentity_, IdentityMatchesDisk_, RestoreIdentityBackups_ } from "./machine-identity.mjs";
import { CheckStandaloneAccountBinding_ } from "./standalone-account-binding.mjs";
import { LocalProviderCredentialStore } from "./local-provider-credential-store.mjs";
import {
  BuildRelayDeviceLoginUrl_,
  LogPendingVerification,
  OpenRelayDeviceSubscription,
  RELAY_DEVICE_SERVER_URL,
  StartRelayDeviceFlow,
} from "./relay-device-flow.mjs";
// t-07 (spec §4.2 judge-first-then-write): the identity authority and the
// owner state machine. Both are leaf modules (no cycle back into this file).
import { FetchRelayVerifyIdentity_ } from "./relay-identity.mjs";
import { RevokeRelayDeviceCredential_ } from "./relay-credential-revoke.mjs";
import {
  BackupOwnerClaim_,
  DecideOwnerAction_,
  DecideTakeover_,
  ReadOwnerClaim_,
  RemoveOwnClaim_,
  RestoreOwnerClaim_,
  SOURCE_BROWSER,
  SOURCE_CLI_STARTUP,
  SOURCE_UPSTREAM_401,
  WriteOwnerClaim_,
} from "./owner-claim.mjs";

// §5.1 / §7.1 — fire-and-forget post-login preload hook. Circular import with
// provider.mjs is safe (both are `export function` declarations, hoisted;
// no top-level calls). Smoke-tested in relay-device-auth-hook.test.mjs.
import { PreloadAllProviderModels } from "./provider.mjs";

let in_flight_ensure_ = null;
let in_flight_rebind_ = null;
let in_flight_login_apply_ = null;

function DefaultFetch_() { return globalThis.fetch; }

// The one verdict shape every funnel exit returns. `device_token` is null on
// every failure so a caller can never mistake a rejection for a login.
// `message` is null everywhere except rejections that carry an operator-
// actionable text (standalone account_bound reset path, spec 2026-10-25 §4.2)
// — /device/complete surfaces it verbatim on the 403.
// `account_id` is set only on the portal-login verdict (browser node v2 §5);
// every other verdict leaves it null so callers can't mistake a non-portal
// path for a per-user login.
// `avatar_url` (spec 2026-11-03 §5.2) is carried only by the portal-login
// verdict and only when relay verify returned one — the key is omitted
// (conditional spread) on every null/absent case so non-portal verdict shapes
// stay key-identical (G4).
function Verdict_({ ok, code = null, email = null, display_name = null, device_token = null, claimed_now = false, message = null, account_id = null, avatar_url = null, rebind_backup = null, takeover = false, rotated_from = null }) {
  return {
    ok, code, email, display_name, device_token, claimed_now, message, account_id,
    ...(avatar_url !== null ? { avatar_url } : {}),
    ...(rebind_backup !== null ? { rebind_backup } : {}),
    // spec 2026-12-09 §4.2：接管成功才带这两个键 —— 非接管 verdict 的形状逐字节不变。
    ...(takeover ? { takeover: true, rotated_from } : {}),
  };
}

function RejectedVerdict_(code) {
  return Verdict_({ ok: false, code: code ?? null });
}

/**
 * 接管中途失败 → 整体回滚（spec 2026-12-09 §4.2-5「失败即什么都没写」）。
 *
 * 顺序固定：先身份后 owner —— 只还原 owner.json 会留下「新 machine-id + 旧 owner」
 * 的混合盘面。`claim_written` 区分两个回滚点：
 * - false（轮换没落盘就中止）：owner.json 还没被本次流程写过，`rebind_backup === null`
 *   表示接管前本来就没有 claim → 无需还原。
 * - true（凭证写入失败）：本次流程已经写下新 claim，`rebind_backup === null` 时必须把
 *   **我们自己写的那个** claim 撤掉（`RemoveOwnClaim_`），否则节点停在一个没有凭证的
 *   新 owner 手上。
 */
function RollbackTakeover_({ home_dir, backups, rebind_backup, email, code, claim_written = false }) {
  RestoreIdentityBackups_({ backups });
  let owner_restored;
  if (rebind_backup !== null) owner_restored = RestoreOwnerClaim_(rebind_backup, home_dir);
  else if (claim_written) owner_restored = RemoveOwnClaim_(home_dir, email);
  else owner_restored = true;
  return Verdict_({
    ok: false,
    code,
    rebind_backup,
    message: owner_restored
      ? null
      : `owner 记录未能自动还原，请人工检查 ~/.sessionDae/owner.json 与备份 ${rebind_backup || "(无备份)"}`,
  });
}

// THE single credential write point for every relay-device.json write path:
// the browser /device/start background subscription, the startup console
// poller, the upstream-401 rebind, and the `sessionDae login` CLI leg
// (t-10, source cli_login). None of them writes the credential itself.
//
// §4.2 顺序强制 (judge-first-then-write, spec-review Y5): (1) ask relay who
// this is → (2) owner state machine decision → (3) only then write owner.json
// and the credential. The blob's own `result.user.email` is NEVER trusted
// (the browser hand-off path is tamperable, spec §5 #7) — both the stored
// `user` and the claim email come from the relay-verified identity.
//
// `source` (default cli_startup, i.e. the startup poller / CLI leg) picks the
// §4.2 table row (v2 §5.1): browser and cli_startup/cli_login may perform the
// first claim on an unclaimed node, upstream_401 may never claim.
//
// Verdict: { ok, code, email, display_name, device_token, claimed_now }.
export async function ApplyDeviceFlowResult_(home_dir, result, ctx = null, opts = {}) {
  const { server_url, fetch_impl, source = SOURCE_CLI_STARTUP, allow_takeover = false } = opts;
  if (result?.status !== "complete") {
    // Short-circuit BEFORE any network call: a non-complete terminal carries
    // no credential to judge, so the verify fetch must never fire.
    console.warn("[relay-device-auth] device flow ended:", result?.status, result?.error || "");
    return RejectedVerdict_(result?.status);
  }

  // (1) Authoritative identity: an authenticated server→relay call. Fail
  // closed — a tampered/blob email or an unreachable relay means NO login.
  const verified = await FetchRelayVerifyIdentity_({
    server_url,
    token: result.device_token,
    fetch_impl,
  });
  if (!verified.ok) {
    console.warn("[relay-device-auth] device flow identity verify failed:", verified.code, source);
    return RejectedVerdict_(verified.code);
  }
  const identity = verified.identity;

  // (1.5) Standalone single-account binding (spec 2026-10-25 §4.2): a
  // standalone browser-node binds to the first account that logs in; a later
  // login from a different account is rejected BEFORE any write (owner claim
  // AND credential both stay unwritten — the reset path names both files).
  // Runs before the owner gate so the standalone form's authoritative error
  // (account_bound + reset path) wins over the generic owner_email_mismatch.
  // Non-standalone: config.standalone is falsy → always ok → zero change.
  const binding = CheckStandaloneAccountBinding_({
    config: ctx?.config,
    home_dir,
    incoming_account_id: result.account_id ?? identity.id,
  });
  if (!binding.ok) {
    console.warn("[relay-device-auth] standalone account binding rejected:", binding.error, source);
    return Verdict_({ ok: false, code: binding.error, message: binding.message });
  }

  // (1.6) Portal mode (browser node v2 §5): per-user login. Short-circuit
  // BEFORE the owner gate / credential write / login force-fetch — portal
  // mode bypasses the entire owner-gate path. The instance has no owner;
  // each user's binding lives in the encrypted identity pool, keyed by
  // account. The verdict carries the verified identity + device_token +
  // account_id so /device/complete can mint the portal_session cookie and
  // upsert the identity pool. ZERO disk writes on this node (no owner.json,
  // no relay-device.json, no key-credential.json, no gate-secret), and the
  // post-credential-write force-fetch MUST NOT fire (nothing was written).
  if (ctx?.config?.portal === true) {
    return Verdict_({
      ok: true,
      code: "portal_login",
      email: identity.email,
      display_name: identity.displayName ?? null,
      device_token: result.device_token,
      account_id: identity.id,
      avatar_url: identity.avatarUrl ?? null,
      claimed_now: false,
      message: null,
    });
  }

  // (2) Owner decision — pure, and strictly before any write.
  //
  // `opts.rebind` (sessionDae login --rebind) is the explicit takeover path
  // for a node handed from one person to another (2026-11-23: a container
  // copied from a colleague arrived with their owner.json AND their machine
  // identity). Without it the owner gate still fails closed — an arbitrary
  // relay user who can ssh in must not silently claim someone else's node.
  //
  // `opts.allow_takeover` (spec 2026-12-09 §4.2) is the NEW sanctioned path:
  // the caller proved local presence (CLI on this box, or a loopback browser
  // that passed the local gate), so the freshly verified identity wins. It is
  // OFF by default — remote browsers and the server's own auto flows
  // (cli_startup / upstream_401) keep the fail-closed owner gate.
  // `claim` 必须可重赋值：并发接管分支（下面 rebind_backup === null）会把它换成
  // 重新读到的盘面，else 分支的 owner 判定必须基于那一刻的状态。
  let claim = ReadOwnerClaim_(home_dir);
  const stored_credential = new RelayDeviceCredentialStore(home_dir).Read();
  // 所有权转移后要在 relay 上吊销原 owner 的凭证（目标架构 5.8）。凭证一旦被覆盖，
  // 这枚旧 token 就无处可取，所以先记下来；吊销放到本地写入全部成功之后。
  const previous_token = stored_credential.ok && stored_credential.token !== result.device_token
    ? stored_credential.token
    : null;
  let ownership_transferred = false;
  let takeover = allow_takeover === true && DecideTakeover_({
    claim,
    credential_user_email: stored_credential.ok ? stored_credential.user?.email ?? null : null,
    email: identity.email,
  });

  let rebind_backup = null;
  let rotated_from = null;
  // 轮换留下的 *.pre-rebind-* 备份 —— 接管后半段（凭证写入）失败时要用它回滚。
  let identity_backups = [];
  let decision;
  if (takeover) {
    // a. 备份旧 owner 记录 —— 无审计痕迹不接管（fail closed）。
    try {
      rebind_backup = BackupOwnerClaim_(home_dir);
    } catch (err) {
      console.warn("[relay-device-auth] takeover: owner claim backup failed:", err?.code || err?.message || err);
      return RejectedVerdict_(err?.code || "owner_claim_backup_failed");
    }
    if (rebind_backup === null) {
      // 并发接管：owner.json 在我们读状态之后被另一个流程移走了。重新判定 ——
      // 若节点此刻已经属于本账号，就走普通登录路径，绝不二次轮换身份
      // （二次轮换会把前一个流程刚注册的 relay 行搁置，留下两条 machine 记录）。
      // 重新读到的 claim 必须**回写进 `claim`**：else 分支的 DecideOwnerAction_
      // 若继续用上面那份备份前的快照，同账号并发重登会被旧 owner 的快照误判成
      // owner_email_mismatch（review round-2 RED）。
      claim = ReadOwnerClaim_(home_dir);
      const credential_now = new RelayDeviceCredentialStore(home_dir).Read();
      takeover = DecideTakeover_({
        claim,
        credential_user_email: credential_now.ok ? credential_now.user?.email ?? null : null,
        email: identity.email,
      });
    }
  }
  if (takeover) {
    // b. 轮换整组身份（machine-id + machine-key + access.key）。继承来的
    //    access.key 是旧 owner 在 peer DEK 信封上的收件人密钥 —— 沿用它等于
    //    把新账号节点的解密能力留给旧 owner。
    let rotated;
    try {
      rotated = RotateIdentity_({ home_dir, reason: "login_takeover" });
    } catch (err) {
      console.warn("[relay-device-auth] takeover: identity rotation threw:", err?.message || err);
      RestoreOwnerClaim_(rebind_backup, home_dir);
      return Verdict_({ ok: false, code: "identity_rotation_failed", rebind_backup });
    }
    // RotateIdentity_ 吞掉写盘错误（只 console.warn），必须回读校验**三个文件**
    // —— 只比 machine-id 会漏掉「id 写成功、machine-key / access.key 写失败」的
    // 部分写：那时凭证会绑到新 id，而盘上的加密材料仍是继承来的。
    if (!IdentityMatchesDisk_({ home_dir }, rotated)) {
      console.warn("[relay-device-auth] takeover: identity rotation did not land on disk; aborting and rolling back");
      return RollbackTakeover_({
        home_dir, backups: rotated.backups, rebind_backup, email: identity.email,
        code: "identity_rotation_failed",
      });
    }
    identity_backups = rotated.backups;
    rotated_from = rotated.rotated_from;
    console.warn(
      "[relay-device-auth] takeover: previous owner claim backed up to",
      rebind_backup || "(none)",
      "; identity rotated",
      `${String(rotated_from || "?").slice(0, 8)} → ${String(rotated.machine_id).slice(0, 8)}`,
      "; claiming for", identity.email,
    );
    decision = { ok: true, should_claim: true };
  } else {
    decision = DecideOwnerAction_({ claim, email: identity.email, source });
    if (!decision.ok && opts.rebind === true && decision.code === "owner_email_mismatch") {
      // A backup failure must degrade to a rejected verdict, never escape into
      // the background terminal handler as an uncaught throw — the same rule
      // WriteOwnerClaim_ follows below. Failing here also means we must NOT
      // claim: without the preserved trail the handover is not auditable.
      try {
        rebind_backup = BackupOwnerClaim_(home_dir);
      } catch (err) {
        console.warn("[relay-device-auth] --rebind: owner claim backup failed:", err?.code || err?.message || err);
        return RejectedVerdict_(err?.code || "owner_claim_backup_failed");
      }
      console.warn(
        "[relay-device-auth] --rebind: previous owner claim backed up to",
        rebind_backup || "(none)",
        "; claiming for", identity.email,
      );
      decision = { ok: true, should_claim: true };
      ownership_transferred = true;
    }
    if (!decision.ok) {
      console.warn("[relay-device-auth] device flow rejected by owner gate:", decision.code, source);
      return RejectedVerdict_(decision.code);
    }
  }

  // (3) First claim (v2 §5.1: browser and cli sources may claim).
  // WriteOwnerClaim_ THROWS (owner_already_claimed /
  // owner_claim_contention) rather than overwriting a claim that landed since
  // our read; a throw must degrade to a failed verdict — never escape into the
  // background terminal handler, never count as a login.
  let claimed_now = false;
  if (decision.should_claim) {
    try {
      WriteOwnerClaim_(home_dir, identity.email);
      claimed_now = true;
    } catch (err) {
      console.warn("[relay-device-auth] owner claim write failed:", err?.code || err?.message || err, source);
      return RejectedVerdict_(err?.code);
    }
  }

  // (4) Credential write allowed. R2 首登判定 MUST 捕获在 store.Write() 之前 ——
  // Write 会创建 relay-device.json,之后判定恒 false。只看 relay 渠道自己的
  // 凭证文件:key-credential.json 在盘不构成 relay「重登」——那是渠道切换,
  // later-login-wins(spec §4.2:relay 投影盖 key 投影值)要求 first_login
  // 语义。静态 import relay-config-apply 会闭 4-module 环,这里 inline
  // 同一逻辑(单源在 relay-config-apply.mjs:IsFirstLogin_)。
  const was_first_login = !existsSync(join(home_dir, ".sessionDae", "relay-device.json"));
  const store = new RelayDeviceCredentialStore(home_dir);
  try {
    store.Write({
      token: result.device_token,
      account_id: result.account_id ?? identity.id,
      // spec 2026-12-08 §4.8：把凭证绑定到本机 machine-id —— 克隆镜像带着别人的
      // relay-device.json 上线时，boot 期校验会 fail closed（拒绝注册）。
      // 接管路径下这里读到的是**轮换之后**的 id（回读盘面，不信内存返回值）。
      machine_id: ReadIdentity_({ home_dir }).machine_id,
      // §5 #7: the projection carries the VERIFIED identity only.
      user: {
        id: identity.id,
        email: identity.email,
        displayName: identity.displayName,
        avatarUrl: identity.avatarUrl,
      },
      scopes: result.scopes,
      expires_at: result.expires_at,
    });
  } catch (err) {
    // 非接管路径零变化：今天就是抛出去，由调用方按失败处理。
    if (!takeover) throw err;
    // 接管后半段失败（ENOSPC / EACCES / 目标路径被占）→ 必须整体回滚，否则盘面停在
    // 「新身份 + 新 owner + 旧凭证」：旧 owner 的 token 绑在已经不存在的 machine-id
    // 上，而运行中的服务仍以旧账号活着（spec 2026-12-09 §4.2-5 / §5-4）。
    console.warn("[relay-device-auth] takeover: credential write failed, rolling back:", err?.message || err);
    return RollbackTakeover_({
      home_dir, backups: identity_backups, rebind_backup, email: identity.email,
      code: "credential_write_failed", claim_written: claimed_now,
    });
  }
  // §4.4 互斥:relay 登录成立即清对侧 key 凭证(后登者胜;单写点覆盖
  // CLI RunDeviceFlowOnce_ 与浏览器 StartBackgroundDeviceSubscription 两条路径)。
  new KeyCredentialStore(home_dir).Clear();
  // §4.4 three-way mutex: relay SSO wins -> clear local provider marker too,
  // otherwise status would report a stale mode:"local" + stale local_base_url
  // after a successful relay SSO takeover.
  new LocalProviderCredentialStore(home_dir).Clear();
  if (takeover) ownership_transferred = true;
  if (ownership_transferred && previous_token) {
    // 本地写入已经全部成功、不会再回滚，这时才吊销旧凭证：转移中途失败并回滚的话，
    // 节点仍属于原 owner，他的凭证必须继续有效。失败只记日志，不影响转移结果。
    const revoked = await RevokeRelayDeviceCredential_({
      server_url: server_url || RELAY_DEVICE_SERVER_URL,
      token: previous_token,
      ...(fetch_impl ? { fetch_impl } : {}),
    });
    if (revoked.ok) {
      console.warn("[relay-device-auth] takeover: previous owner's relay credential revoked");
    } else {
      console.warn("[relay-device-auth] takeover: could not revoke the previous owner's relay credential:", revoked.reason);
    }
  }
  if (ctx) {
    PreloadAllProviderModels(ctx).catch((err) => {
      console.warn("[relay-device-auth] post-login preload failed:", err?.message || err);
    });
  }
  // §4.2: login = authoritative projection write. Fire-and-forget force
  // fetch via DYNAMIC import (static import would close the 4-module
  // cycle key-auth→provider→relay-device-auth→relay-config-apply→key-auth).
  // ctx is NOT gated — any complete = user-approved login = authoritative.
  // Failure warn-only: relay-server just proved alive via the SSE complete
  // event, and the credential itself is already written; the poller still
  // repairs missing/damaged settings.json later.
  // mode (R2): 首登 = 首登投影(深合并 server-on-top,唯一允许整文件
  // 覆盖);重登(凭证已在盘)= 幂等补缺(只补缺失/空键)。
  // 接管强制 first_login：拷贝来的 ~/.claude/settings.json 里留着**旧 owner 的
  // ANTHROPIC_AUTH_TOKEN**，gap_fill 只补空键、绝不覆盖非空值 —— 不强制覆盖就等于
  // 新 owner 继续用旧账号的网关凭证（spec 2026-12-09 §2.3 B5）。
  in_flight_login_apply_ = import("./relay-config-apply.mjs")
    .then(({ FetchAndApplyRelayConfigs }) => FetchAndApplyRelayConfigs({
      home_dir, token: result.device_token, force: true,
      mode: takeover || was_first_login ? "first_login" : "idempotent_gap_fill",
      ...(server_url ? { server_url } : {}),
      ...(fetch_impl ? { fetch_impl } : {}),
    }))
    .catch((err) => console.warn("[relay-device-auth] login config apply failed:", err?.message || err))
    // Report-shaped failures (non-2xx / no token) RESOLVE with `errors` — a
    // throw-only catch would drop them silently. Surface them here so every
    // funnel path (CLI leg included) keeps the visibility the old per-path
    // "⚠ Could not sync relay configs" warning had.
    .then((report) => {
      if (report?.errors?.length) {
        console.warn(
          `[relay-device-auth] login config apply reported ${report.errors.length} error(s): ${report.errors.map((e) => e?.error).join("; ")}`,
        );
      }
      return report;
    });
  return Verdict_({
    ok: true,
    email: identity.email,
    display_name: identity.displayName,
    device_token: result.device_token,
    claimed_now,
    ...(rebind_backup !== null ? { rebind_backup } : {}),
    ...(takeover ? { takeover: true, rotated_from } : {}),
  });
}

async function RunDeviceFlowOnce_({ home_dir, server_url, fetch_impl, EventSourceImpl, BackoffMs, ctx, source = SOURCE_CLI_STARTUP } = {}) {
  const started = await StartRelayDeviceFlow({ server_url, fetch_impl });
  // t-o4: relay /code no longer returns verification_uri/user_code (spec §4
  // v3). The node-side console flow (EnsureRelayDeviceToken / HandleRelay401)
  // has no operator URL to print — relay-device-flow.mjs just records the
  // session_id to relay-device-pending.log for post-mortem. The login_url is
  // relay's own device login page (same builder as the CLI leg, 2026-11-06):
  // the node's localhost/LAN origin is never used — the operator's browser is
  // on another device.
  const login_url = BuildRelayDeviceLoginUrl_({ server_url, session_id: started.session_id });
  LogPendingVerification({
    home_dir,
    login_url,
    session_id: started.session_id,
  });
  // The SSE endpoint handles its own deadline (Canon's expires_in) and
  // internal retry on transient connection drops. No local deadline /
  // wait-loop / backoff needed — relay-server drives polling cadence.
  // BackoffMs is forwarded only for tests (production uses SSE_BACKOFF_MS).
  const handle = OpenRelayDeviceSubscription({
    server_url,
    device_code: started.device_code,
    EventSourceImpl,
    BackoffMs,
  });
  // Await opened (fast, ms) so callers know the subscription is established
  // before awaiting the terminal outcome. If opened rejects (terminal fired
  // before open — shouldn't happen per EventSource spec, but defensively),
  // log and continue; the terminal handler below still writes the credential
  // if status was complete.
  try {
    await handle.opened;
  } catch (err) {
    console.warn("[relay-device-auth] SSE open failed:", err?.message || err);
  }
  const result = await handle.terminal;
  // Old contract preserved: token on success, null on any rejection.
  const verdict = await ApplyDeviceFlowResult_(home_dir, result, ctx, { server_url, fetch_impl, source });
  return verdict.ok ? verdict.device_token : null;
}

// Start a background SSE subscription for an already-initiated device flow
// (device_code obtained from StartRelayDeviceFlow). Returns the
// OpenRelayDeviceSubscription handle. The terminal handler runs in the
// background — writes the device_token to ~/.sessionDae/relay-device.json
// on complete, logs non-complete outcomes, never throws to the caller.
//
// The /api/auth/device/start handler awaits `handle.opened` (fast, ms) to
// confirm the node-side subscription is established BEFORE returning to the
// browser. This makes the node the FIRST subscriber, locking the complete
// event variant to headless (which carries device_token). The browser
// (subscribing after, via relay-app's subscribeRelayDevice) becomes a passive
// subscriber and receives the headless variant — it ignores the device_token
// and just calls /api/auth/status, which reads the credential this
// background subscription wrote.
//
// Singleflight semantics for the CLI ensure/rebind path
// (in_flight_ensure_ / in_flight_rebind_) are unaffected — each
// /device/start call gets a fresh device_code from StartRelayDeviceFlow, so
// no second SSE subscription is opened for the same device_code.
//
// fetch_impl is a pass-through for tests (same injection pattern as
// EventSourceImpl). It is NOT forwarded to OpenRelayDeviceSubscription —
// relay-device-flow.mjs drops extra keys — but IS threaded to
// ApplyDeviceFlowResult_ opts so the identity verify + login force-fetch stay
// hermetic.
//
// t-07: `source` (default browser, the only caller of this function in the
// server) feeds the §4.2 owner table, and `on_result` (optional) observes the
// funnel verdict EXACTLY ONCE per terminal — used by the /device/complete
// route to answer the browser's cookie request. The handler AWAITS the
// callback inside its own try/catch, so a sync throw or an async rejection is
// contained (logged, never unhandled); a throw out of the funnel itself still
// emits a rejected `internal_error` verdict rather than going silent.
export function StartBackgroundDeviceSubscription({
  home_dir,
  server_url,
  device_code,
  EventSourceImpl,
  BackoffMs,
  ctx,
  fetch_impl,
  source = SOURCE_BROWSER,
  // spec 2026-12-09 §4.4：调用方在 /device/start 时捕获「本机 loopback + 已过
  // 本机门」这个事实（SSE terminal 在后台 resolve，届时已无请求上下文）。
  // 缺省 false —— 远程浏览器登录永远不能接管别人的节点。
  allow_takeover = false,
  on_result,
} = {}) {
  const handle = OpenRelayDeviceSubscription({
    server_url,
    device_code,
    EventSourceImpl,
    BackoffMs,
  });
  handle.terminal
    .then(async (result) => {
      let verdict;
      try {
        verdict = await ApplyDeviceFlowResult_(home_dir, result, ctx, { server_url, fetch_impl, source, allow_takeover });
      } catch (err) {
        // The flow IS terminal — a throw out of the funnel (e.g. a credential
        // store fs error) must still resolve the observer, otherwise the
        // /device/complete waiter stays on 202 until the flow TTL expires.
        console.error("[relay-device-auth] background device flow credential write error:", err?.message || err);
        verdict = RejectedVerdict_("internal_error");
      }
      try {
        await on_result?.(verdict);
      } catch (err) {
        console.error("[relay-device-auth] background device flow on_result callback error:", err?.message || err);
      }
    })
    .catch((err) => {
      // terminal is a resolve-only Promise (OpenRelayDeviceSubscription never
      // rejects it), but be defensive — background errors MUST NOT crash the
      // node.
      console.error("[relay-device-auth] background device flow terminal rejected:", err?.message || err);
    });
  return handle;
}

// v2 §5.2 branch 2: an unclaimed node holding a FRESH relay credential is the
// "already logged in before the gate existed" population (§3.2). Prove the
// email with relay verify and project it into owner.json — the credential is
// already valid, so it is never rewritten and key/local stores are untouched
// (§7: this is the deliberate second owner.json write point, verify-before-claim
// + exclusive-create, same discipline as the funnel).
async function MigrateUnclaimedFreshToken_({ home_dir, store, server_url, fetch_impl }) {
  const read = store.Read();
  if (!read.ok || typeof read.token !== "string" || read.token.length === 0) return null;
  const verified = await FetchRelayVerifyIdentity_({
    server_url,
    token: read.token,
    fetch_impl,
  });
  if (!verified.ok) {
    console.warn("[relay-device-auth] unclaimed auto-migrate verify failed:", verified.code);
    return null; // fail closed — retry next poll cycle, never claim on a guess
  }
  const email = verified.identity.email;
  try {
    WriteOwnerClaim_(home_dir, email);
  } catch (err) {
    // §10 race with a browser first claim: linkSync EEXIST decides one winner.
    // Same email → idempotent; anything else → fail closed (do not report a
    // login the node explicitly refused).
    const claim = ReadOwnerClaim_(home_dir);
    if (claim.claimed !== true || claim.email !== email.trim()) {
      console.warn("[relay-device-auth] unclaimed auto-migrate claim failed:", err?.code || err?.message || err);
      return null;
    }
  }
  console.log("[relay-device-auth] auto-migrated owner claim from fresh relay credential:", email);
  return read.token;
}

// The fresh-token shortcut (both the ensure entry check and its singleflight
// re-check) is only valid on a CLAIMED node. The credential is no proof of
// ownership by itself, so an unclaimed node never short-circuits here: v2 §5.2
// routes it to auto-migration (fresh credential → verify-and-claim) or to null
// (no/expired credential → the browser owns the first claim, §5.4).
function HasClaimedFreshToken_(store, home_dir) {
  if (!store.HasFreshToken()) return false;
  return ReadOwnerClaim_(home_dir).claimed === true;
}

export async function EnsureRelayDeviceToken({ home_dir, server_url, fetch_impl, EventSourceImpl, BackoffMs, ctx } = {}) {
  const fetch_ = fetch_impl || DefaultFetch_();
  const base = (server_url || RELAY_DEVICE_SERVER_URL).replace(/\/+$/, "");
  const store = new RelayDeviceCredentialStore(home_dir);
  if (HasClaimedFreshToken_(store, home_dir)) {
    const read = store.Read();
    return read.ok ? read.token : null;
  }
  if (in_flight_rebind_) return in_flight_rebind_;
  if (in_flight_ensure_) return in_flight_ensure_;
  in_flight_ensure_ = (async () => {
    try {
      if (HasClaimedFreshToken_(store, home_dir)) {
        const read = store.Read();
        return read.ok ? read.token : null;
      }
      // v2 §5.2 branch 2: unclaimed + fresh credential → verify-and-claim.
      if (store.HasFreshToken()) {
        return await MigrateUnclaimedFreshToken_({
          home_dir, store, server_url: base, fetch_impl: fetch_,
        });
      }
      // v2 §5.2 branch 4 (§5.4): unclaimed + no/expired credential → nothing
      // to do; the browser's first device flow claims the node (§3.1 情况 1).
      // v1 started a console device flow here — the third concurrent flow
      // that confused operators (§2.3).
      if (ReadOwnerClaim_(home_dir).claimed !== true) return null;
      // v2 §5.2 branch 3 (unchanged): claimed + expired credential → console flow.
      return await RunDeviceFlowOnce_({ home_dir, server_url: base, fetch_impl: fetch_, EventSourceImpl, BackoffMs, ctx });
    } catch (err) {
      console.warn("[relay-device-auth] ensure error:", err?.message || err);
      return null;
    } finally {
      in_flight_ensure_ = null;
    }
  })();
  return in_flight_ensure_;
}

export async function HandleRelay401({ home_dir, server_url, fetch_impl, EventSourceImpl, BackoffMs, ctx, rejected_token } = {}) {
  const fetch_ = fetch_impl || DefaultFetch_();
  const base = (server_url || RELAY_DEVICE_SERVER_URL).replace(/\/+$/, "");
  if (rejected_token) {
    // A login may have completed while this HTTP request was in flight.
    // Never clear a replacement credential or adopt it across an owner change.
    const current = new RelayDeviceCredentialStore(home_dir).Read();
    if (current.ok && current.token !== rejected_token) return null;
  }
  if (in_flight_rebind_) return in_flight_rebind_;
  in_flight_rebind_ = (async () => {
    try {
      const store = new RelayDeviceCredentialStore(home_dir);
      store.Clear();
      // §4.2 row 3 (#15): a 401 rebind may never perform the FIRST claim — an
      // unclaimed node is rejected instead of being claimed by whatever email
      // upstream happened to answer with.
      return await RunDeviceFlowOnce_({
        home_dir, server_url: base, fetch_impl: fetch_, EventSourceImpl, BackoffMs, ctx,
        source: SOURCE_UPSTREAM_401,
      });
    } finally {
      in_flight_rebind_ = null;
    }
    // t-o3 (spec §2 item 4): NO catch here. RunDeviceFlowOnce_ maps SSE
    // transient terminals (expired/denied/error) to a null return via the
    // verdict.ok ? token : null path — they never throw into this scope. Only
    // REAL failures (credential write fs error, owner_already_claimed /
    // owner_claim_contention throw, relay /code unreachable) escape, and those
    // must propagate so the 401 surface stays truthful. Both production
    // callers already contain a throw: provider.mjs FetchRelayModelsWithRetry
    // catch (→ null + fallback chain), relay-machine-client
    // _RefreshTokenAndReconnect catch (→ _ScheduleReconnect). The old
    // `console.warn + return null` swallowed a real bug as a silent null.
  })();
  return in_flight_rebind_;
}

export const _Internal = {
  RunDeviceFlowOnce_,
  ApplyDeviceFlowResult_,
  StartBackgroundDeviceSubscription,
  ClearSingleflightForTests() {
    in_flight_ensure_ = null;
    in_flight_rebind_ = null;
  },
  GetInFlightLoginApplyForTests() {
    return in_flight_login_apply_;
  },
  ClearInFlightLoginApplyForTests() {
    in_flight_login_apply_ = null;
  },
};
