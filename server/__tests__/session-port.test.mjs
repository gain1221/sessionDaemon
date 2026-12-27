// sessionDae/server/__tests__/session-port.test.mjs
// 从 1.0.149 移植的会话相关修复：
//   - btw/侧边会话继承父会话 bypass 权限 + 加载后对账
//   - 导入会话真实 created_at 保留且 Update 不可改写
//   - 子代理文件指纹包含 ctime/inode

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SessionStore } from "../session-store.mjs";
import { PtyManager } from "../pty-manager.mjs";
import { ComputeAgentSignature } from "../services/agent-registry.mjs";
import { MakeTempHome_ } from "./helpers.mjs";

const PARENT_ID = "11111111-1111-4111-8111-111111111111";
const CHILD_ID = "22222222-2222-4222-8222-222222222222";

function WriteSessionsFixture_(dir, parent_bypass, child_bypass = false) {
  writeFileSync(join(dir, "sessions.json"), JSON.stringify({
    _schema_version: 5,
    sessions: [
      {
        id: PARENT_ID, name: "parent", workspace: dir, status: "stopped", pid: null,
        created_at: 1000, last_active_at: 1000,
        features: { bypass_permissions: parent_bypass, model: "", thinking: "enabled", effort: "high", provider: "" },
      },
      {
        id: CHILD_ID, name: "btw", workspace: dir, status: "stopped", pid: null,
        created_at: 1000, last_active_at: 1000,
        side_parent_id: PARENT_ID, side_request_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        features: { bypass_permissions: child_bypass, model: "", thinking: "enabled", effort: "high", provider: "" },
      },
    ],
    deleted_ids: [],
  }, null, 2), "utf8");
}

test("SessionStore：btw 子会话加载后继承父会话 bypass_permissions（双向）", () => {
  const home = MakeTempHome_();
  try {
    WriteSessionsFixture_(home.dir, true, false);
    const store = new SessionStore(home.dir);
    assert.equal(store.Get(CHILD_ID).features.bypass_permissions, true);

    const dir2 = MakeTempHome_();
    try {
      WriteSessionsFixture_(dir2.dir, false, true);
      const store2 = new SessionStore(dir2.dir);
      assert.equal(store2.Get(CHILD_ID).features.bypass_permissions, false);
    } finally { dir2.Cleanup(); }
  } finally { home.Cleanup(); }
});

test("SessionStore：Create 支持指定 created_at，Update 不可改写已有 created_at", () => {
  const home = MakeTempHome_();
  try {
    const store = new SessionStore(home.dir);
    const s = store.Create({ name: "imported", workspace: home.dir, created_at: 1234567890 });
    assert.equal(s.created_at, 1234567890);
    store.Update(s.id, { created_at: 9999999999, name: "renamed" });
    assert.equal(store.Get(s.id).created_at, 1234567890);
    assert.equal(store.Get(s.id).name, "renamed");
  } finally { home.Cleanup(); }
});

test("PtyManager：btw 会话参数继承父级 bypass（dangerously-skip vs default）", () => {
  const home = MakeTempHome_();
  try {
    const pm = new PtyManager("C:/dummy/sessiondae-cli", { canonical_home: home.dir, factory_workspace_cwd: home.dir });
    const argsBypass = pm.BuildCliArgs_(
      { bypass_permissions: true }, false, home.dir, "sid-1", null, null, home.dir, null, null, true,
    );
    assert.ok(argsBypass.includes("--dangerously-skip-permissions"));
    assert.ok(!argsBypass.includes("--permission-mode"));
    assert.ok(argsBypass.includes("--append-system-prompt"));
    assert.match(argsBypass[argsBypass.indexOf("--append-system-prompt") + 1], /btw/);

    const argsDefault = pm.BuildCliArgs_(
      { bypass_permissions: false }, false, home.dir, "sid-2", null, null, home.dir, null, null, true,
    );
    const i = argsDefault.indexOf("--permission-mode");
    assert.ok(i >= 0);
    assert.equal(argsDefault[i + 1], "default");
    assert.ok(!argsDefault.includes("--dangerously-skip-permissions"));
  } finally { home.Cleanup(); }
});

test("ComputeAgentSignature：指纹包含 ctimeMs 与 inode 字段", () => {
  const home = MakeTempHome_();
  try {
    const agents_dir = join(home.dir, ".claude", "agents");
    mkdirSync(agents_dir, { recursive: true });
    writeFileSync(join(agents_dir, "a.md"), "# agent\n", "utf8");
    const ctx = { config: { home_dir: home.dir, effective_home: home.dir } };
    const sig = ComputeAgentSignature(ctx);
    const token = sig.split("|").pop().split(",")[0];
    assert.equal(token.split(":").length, 5, `expected name:mtime:ctime:ino:size, got ${token}`);
  } finally { home.Cleanup(); }
});
