// sessionDae/server/__tests__/standby-auto-pair.test.mjs
// 本地自动配对：POST /api/standby/:agent/auto-pair 的准入条件与令牌轮换（直写 / 投递两条路径）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StandbyConfig, AgentPaths } from "../services/standby-paths.mjs";
import {
  CliInit,
  ReadCliDeliveries,
  ApplyCliDelivery,
  RemoveCliDelivery,
} from "../services/standby-cli.mjs";
import { Sha256 } from "../services/standby-blobs.mjs";
import { DecideStandbyCredential, ReadOwnerTokenHash } from "../services/standby-auth.mjs";
import { AcquireLock, LockIdentity, ReleaseLock } from "../services/long-task-lock.mjs";
import {
  CanStandbyAutoPair_,
  HandleStandbyAutoPair_,
  AUTO_PAIR_LOCAL_ONLY_CODE,
} from "../routes/standby-api.mjs";
import { MakeFakeRes_, WaitFor_ } from "./helpers.mjs";

const AGENT = "assistant";
const LOCAL_OPEN = { ok: true, mode: "local-open" };
const LOCAL = { ok: true, mode: "local" };

function MakeReq_({
  agent = AGENT,
  remote = "127.0.0.1",
  host = "127.0.0.1:3199",
  origin = undefined,
  gate = LOCAL_OPEN,
} = {}) {
  return {
    params: { agent },
    headers: { host, ...(origin ? { origin } : {}) },
    socket: { remoteAddress: remote },
    gate_auth: gate,
  };
}

function MakeCtx_({ auth_mode = "local", portal = false } = {}) {
  return { config: { auth_mode, portal } };
}

async function SetupAgent_() {
  const home = mkdtempSync(join(tmpdir(), "sessionDae-auto-pair-"));
  const cfg = StandbyConfig({}, join(home, "data"));
  const config = {
    name: AGENT,
    instance: "7a79d967",
    owner: { email: "local@desktop-test" },
    model: "deepseek-v4-flash",
    effort: "max",
    repos: [],
    channel: {},
  };
  await CliInit(cfg, { agent: AGENT, config });
  const paths = AgentPaths(cfg, AGENT);
  const sb = { cfg, agents: new Map([[AGENT, { name: AGENT, paths, config }]]) };
  return { home, cfg, paths, sb };
}

async function CallAutoPair_(ctx, sb, req) {
  const res = MakeFakeRes_();
  HandleStandbyAutoPair_(ctx, sb, req, res);
  await WaitFor_(() => res.status !== null, { timeout_ms: 4000 });
  return res;
}

test("本地自动配对：直写路径签发新令牌，旧令牌立即失效", async () => {
  const { home, paths, sb } = await SetupAgent_();
  try {
    const ctx = MakeCtx_();
    // 准入谓词：本机回环 + 本地模式 + local-open 登录门 → 允许
    assert.equal(CanStandbyAutoPair_(ctx, MakeReq_()), true);
    assert.equal(CanStandbyAutoPair_(ctx, MakeReq_({ gate: LOCAL })), true);

    const res = await CallAutoPair_(ctx, sb, MakeReq_());
    assert.equal(res.status, 200);
    const token = res.json().token;
    assert.equal(typeof token, "string");
    assert.ok(token.length >= 16);
    const hash = ReadOwnerTokenHash(paths);
    assert.equal(hash, Sha256(token));
    assert.equal(DecideStandbyCredential({
      owner_token: token,
      token_sha256: hash,
      is_local: true,
      portal: false,
      node_claimed: false,
      gate: LOCAL_OPEN,
      owner_email: "local@desktop-test",
    }).role, "owner");

    // 再次自动配对 = 轮换：旧令牌不再通过
    const res2 = await CallAutoPair_(ctx, sb, MakeReq_());
    assert.equal(res2.status, 200);
    const token2 = res2.json().token;
    assert.notEqual(token2, token);
    assert.equal(ReadOwnerTokenHash(paths), Sha256(token2));
    const stale = DecideStandbyCredential({
      owner_token: token,
      token_sha256: ReadOwnerTokenHash(paths),
      is_local: true,
      portal: false,
      node_claimed: false,
      gate: LOCAL_OPEN,
      owner_email: "local@desktop-test",
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.status, 401);
  } finally {
    try { rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* ignore */ }
  }
});

test("本地自动配对：投递路径（服务持锁）经 Kick 立即应用后再返回令牌", async () => {
  const { home, cfg, paths, sb } = await SetupAgent_();
  const identity = LockIdentity(`standby:${AGENT}`);
  AcquireLock(paths.lock, identity);
  let kicks = 0;
  sb.Kick = async () => {
    kicks += 1;
    for (const d of ReadCliDeliveries(paths)) {
      const config = JSON.parse(readFileSync(paths.agent_json, "utf8"));
      ApplyCliDelivery(paths, d, { read_config: () => config, append_events: () => {} });
      RemoveCliDelivery(paths, d.file);
    }
  };
  try {
    assert.equal(ReadOwnerTokenHash(paths) !== null, true); // CliInit 直写路径留下的旧哈希
    const before = ReadOwnerTokenHash(paths);
    const res = await CallAutoPair_(MakeCtx_(), sb, MakeReq_());
    assert.equal(res.status, 200);
    assert.ok(kicks >= 1, "投递路径必须触发 Kick");
    const token = res.json().token;
    const after = ReadOwnerTokenHash(paths);
    assert.notEqual(after, before);
    assert.equal(after, Sha256(token));
  } finally {
    ReleaseLock(paths.lock, identity);
    try { rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* ignore */ }
  }
});

test("本地自动配对：非本机 / 跨站 / 非本地模式 / portal / 匿名一律拒绝", async () => {
  const { home, cfg, sb } = await SetupAgent_();
  try {
    const ctx = MakeCtx_();
    const cases = [
      ["非回环地址", ctx, MakeReq_({ remote: "10.0.0.8" }), 403],
      ["跨站 Origin", ctx, MakeReq_({ origin: "https://evil.example" }), 403],
      ["relay 模式", MakeCtx_({ auth_mode: "relay" }), MakeReq_(), 403],
      ["portal 模式", MakeCtx_({ portal: true }), MakeReq_(), 403],
      ["匿名登录门", ctx, MakeReq_({ gate: { ok: false, mode: "anonymous" } }), 403],
    ];
    for (const [label, c, req, expected] of cases) {
      assert.equal(CanStandbyAutoPair_(c, req), false, label);
      const res = await CallAutoPair_(c, sb, req);
      assert.equal(res.status, expected, label);
      assert.equal(res.json().code, AUTO_PAIR_LOCAL_ONLY_CODE, label);
    }
    // 同源 Origin 放行
    assert.equal(CanStandbyAutoPair_(ctx, MakeReq_({ origin: "http://127.0.0.1:3199" })), true);
    // 未知 agent → 404（准入通过后）
    const missing = await CallAutoPair_(ctx, sb, MakeReq_({ agent: "nobody" }));
    assert.equal(missing.status, 404);
  } finally {
    try { rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* ignore */ }
  }
});
