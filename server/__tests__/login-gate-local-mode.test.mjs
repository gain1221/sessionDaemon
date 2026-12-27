// sessionDae/server/__tests__/login-gate-local-mode.test.mjs
// 登录门 DecideGate_ / MakeWsVerifyClient_：本地模式 loopback 放行、远程拒绝、
// token 兼容路径、local_open=0 与 relay 模式回归。

import { test } from "node:test";
import assert from "node:assert/strict";
import { DecideGate_, MakeWsVerifyClient_ } from "../services/login-gate.mjs";
import { MakeTempHome_ } from "./helpers.mjs";

function MakeCtx_(home, overrides = {}) {
  return {
    config: { auth_mode: "local", local_open: true, effective_home: home.dir, ...overrides },
    internal_token: "internal-token-xyz",
    local_token: "local-token-abc",
  };
}

test("本地模式：loopback 免 token 放行（local-open）", () => {
  const home = MakeTempHome_();
  try {
    const verdict = DecideGate_(MakeCtx_(home), { headers: {} }, { is_loopback: true });
    assert.equal(verdict.ok, true);
    assert.equal(verdict.mode, "local-open");
  } finally { home.Cleanup(); }
});

test("本地模式：非 loopback 无凭证仍拒绝", () => {
  const home = MakeTempHome_();
  try {
    const verdict = DecideGate_(MakeCtx_(home), { headers: {} }, { is_loopback: false });
    assert.equal(verdict.ok, false);
    assert.equal(verdict.status, 401);
  } finally { home.Cleanup(); }
});

test("本地模式 local_open=0：loopback 回归 token 要求，带 token 仍通过", () => {
  const home = MakeTempHome_();
  try {
    const ctx = MakeCtx_(home, { local_open: false });
    const denied = DecideGate_(ctx, { headers: {} }, { is_loopback: true });
    assert.equal(denied.ok, false);
    assert.equal(denied.code, "local_token_required");

    const via_header = DecideGate_(ctx, { headers: { "x-sessiondae-local-token": "local-token-abc" } }, { is_loopback: true });
    assert.equal(via_header.ok, true);
    assert.equal(via_header.mode, "local");

    const wrong = DecideGate_(ctx, { headers: { "x-sessiondae-local-token": "nope" } }, { is_loopback: true });
    assert.equal(wrong.ok, false);
  } finally { home.Cleanup(); }
});

test("relay 模式：loopback 无 token 仍拒绝（行为不变）", () => {
  const home = MakeTempHome_();
  try {
    const ctx = MakeCtx_(home, { auth_mode: "relay" });
    const verdict = DecideGate_(ctx, { headers: {} }, { is_loopback: true });
    assert.equal(verdict.ok, false);
    assert.equal(verdict.code, "local_token_required");
  } finally { home.Cleanup(); }
});

test("内部桥接 token 在本地模式下仍优先通过（internal）", () => {
  const home = MakeTempHome_();
  try {
    const ctx = MakeCtx_(home, { local_open: false });
    const verdict = DecideGate_(ctx, { headers: { "x-sessiondae-internal": "internal-token-xyz" } }, { is_loopback: false });
    assert.equal(verdict.ok, true);
    assert.equal(verdict.mode, "internal");
  } finally { home.Cleanup(); }
});

test("WebSocket verifyClient：本地模式 loopback 通过，远程 401", () => {
  const home = MakeTempHome_();
  try {
    const verify = MakeWsVerifyClient_(MakeCtx_(home), { is_loopback: (req) => req?.__loopback === true });
    let local_result = null;
    verify({ req: { headers: {}, __loopback: true } }, (...args) => { local_result = args; });
    assert.deepEqual(local_result, [true]);

    let remote_result = null;
    verify({ req: { headers: {}, __loopback: false } }, (...args) => { remote_result = args; });
    assert.equal(remote_result[0], false);
    assert.equal(remote_result[1], 401);
  } finally { home.Cleanup(); }
});
