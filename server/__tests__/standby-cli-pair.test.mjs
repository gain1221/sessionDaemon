// sessionDae/server/__tests__/standby-cli-pair.test.mjs
// standby-cli.mjs：配对链接的默认地址（ReadRunningPort_ / DefaultBase_）——自动读取当前运行端口。

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DefaultBase_, ReadRunningPort_ } from "../standby-cli.mjs";

test("ReadRunningPort_：按 desktop-launcher.lock → desktop-port → server-port 顺序读取端口", () => {
  const home = mkdtempSync(join(tmpdir(), "fc-pair-home-"));
  const dataDir = join(home, ".sessionDae");
  mkdirSync(dataDir, { recursive: true });
  try {
    assert.equal(ReadRunningPort_({ data_dir: dataDir, home_dir: home }), 0);
    writeFileSync(join(dataDir, "server-port"), JSON.stringify({ port: 6001, host: "127.0.0.1" }), "utf8");
    assert.equal(ReadRunningPort_({ data_dir: dataDir, home_dir: home }), 6001);
    writeFileSync(join(dataDir, "desktop-port"), "6002\n", "utf8");
    assert.equal(ReadRunningPort_({ data_dir: dataDir, home_dir: home }), 6002);
    writeFileSync(join(dataDir, "desktop-launcher.lock"), JSON.stringify({ pid: 1, port: 6003, started_at: Date.now() }), "utf8");
    assert.equal(ReadRunningPort_({ data_dir: dataDir, home_dir: home }), 6003);
    // 损坏的文件被忽略，继续用下一来源
    writeFileSync(join(dataDir, "desktop-launcher.lock"), "{bad json", "utf8");
    assert.equal(ReadRunningPort_({ data_dir: dataDir, home_dir: home }), 6002);
  } finally { try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ } }
});

test("DefaultBase_：显式 env 优先 → 当前运行端口 → 默认 3000 / 容器 8890", () => {
  const home = mkdtempSync(join(tmpdir(), "fc-pair-home2-"));
  const dataDir = join(home, ".sessionDae");
  mkdirSync(dataDir, { recursive: true });
  try {
    assert.equal(DefaultBase_({}, { is_container: false, data_dir: dataDir, home_dir: home }), "http://127.0.0.1:3000");
    assert.equal(DefaultBase_({}, { is_container: true, data_dir: dataDir, home_dir: home }), "http://127.0.0.1:8890");
    writeFileSync(join(dataDir, "desktop-launcher.lock"), JSON.stringify({ pid: 1, port: 6946, started_at: Date.now() }), "utf8");
    assert.equal(DefaultBase_({}, { is_container: false, data_dir: dataDir, home_dir: home }), "http://127.0.0.1:6946");
    assert.equal(DefaultBase_({ SESSIONDAE_WEB_PORT: "7000" }, { is_container: false, data_dir: dataDir, home_dir: home }), "http://127.0.0.1:7000");
    assert.equal(DefaultBase_({ PORT: "3000" }, { is_container: false, data_dir: dataDir, home_dir: home }), "http://127.0.0.1:3000");
  } finally { try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ } }
});
