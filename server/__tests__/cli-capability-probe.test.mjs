// sessionDae/server/__tests__/cli-capability-probe.test.mjs
// CLI 能力探测（--version）回归：Windows 下 .cmd 包装器的探测必须能读到 stdout
// （此前 "detached + 管道 + cmd.exe→node" 组合会 exit 0 但无输出 → 新会话被盖成 gen-0）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ResolveCliCaps_, ResetCliCapsForTest_ } from "../services/cli-capability.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "../..");
const MOCK_CMD = resolve(ROOT, "tools/mock-cli/mock-cli.cmd");

function MakeFakeCmd_(lines) {
  const dir = mkdtempSync(join(tmpdir(), "fc-probe-caps-"));
  const file = join(dir, "fake-cli.cmd");
  writeFileSync(file, `@echo off\r\n${lines.join("\r\n")}\r\n`, "utf8");
  return { dir, file };
}

test("探测 tools/mock-cli/mock-cli.cmd：成功解析 2.1.x → bubble:true, probe_status:ok", async () => {
  ResetCliCapsForTest_();
  const caps = await ResolveCliCaps_(MOCK_CMD, { cwd: resolve(__dirname, "..") });
  assert.equal(caps.probe_status, "ok", JSON.stringify(caps));
  assert.equal(caps.bubble, true);
  assert.match(caps.raw_version, /^2\.1\.\d+$/);
});

test("探测 .cmd 包装器：版本低于 2.1.87 → 明确判定 bubble:false（非 bad_output）", async () => {
  const fake = MakeFakeCmd_(["echo 2.1.10 (fake-cli)"]);
  try {
    ResetCliCapsForTest_();
    const caps = await ResolveCliCaps_(fake.file);
    assert.equal(caps.probe_status, "ok", JSON.stringify(caps));
    assert.equal(caps.bubble, false);
    assert.equal(caps.raw_version, "2.1.10");
  } finally { rmSync(fake.dir, { recursive: true, force: true }); }
});

test("探测 .cmd 包装器：非零退出 → bad_output（可重试）", async () => {
  const fake = MakeFakeCmd_(["exit /b 3"]);
  try {
    ResetCliCapsForTest_();
    const caps = await ResolveCliCaps_(fake.file);
    assert.equal(caps.bubble, false);
    assert.equal(caps.probe_status, "bad_output");
  } finally { rmSync(fake.dir, { recursive: true, force: true }); }
});
