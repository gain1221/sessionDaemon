// sessionDae/cli/__tests__/args-input-session.test.mjs
// 参数解析、原始输入解析、会话持久化单测。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ParseArgs_ } from "../src/args.mjs";
import { CreateInputParser_ } from "../src/ui/input.mjs";
import {
  CliSessionStore,
  FindLatestSessionForCwd_,
  LoadSessionFile_,
  IsSafeSessionId_,
} from "../src/session/store.mjs";
import { MakeTempDir_ } from "./helpers.mjs";

test("ParseArgs_：解析版本/打印/模型/权限/多 add-dir/位置提示词", () => {
  const a = ParseArgs_([
    "--version",
    "--bad-flag",
    "--model", "deepseek-v4-flash",
    "--model=other",
  ]);
  assert.equal(a.version, true);
  assert.equal(a.model, "other");

  const b = ParseArgs_(["-p", "请解释代码", "--bare", "--add-dir", "/a", "--add-dir=/b", "--permission-mode", "acceptEdits", "--effort", "high"]);
  assert.equal(b.print, true);
  assert.equal(b.prompt, "请解释代码");
  assert.equal(b.bare, true);
  assert.deepEqual(b.add_dirs, ["/a", "/b"]);
  assert.equal(b.permission_mode, "acceptEdits");
  assert.equal(b.effort, "high");

  const c = ParseArgs_(["--print", "--", "-x", "y"]);
  assert.equal(c.print, true);
  assert.equal(c.prompt, "-x y");
  assert.equal(ParseArgs_(["--resume", "abc-123"]).resume, "abc-123");
  assert.equal(ParseArgs_(["-p"]).print, true);
  assert.equal(ParseArgs_(["--dangerously-skip-permissions"]).bypass, true);
  assert.equal(ParseArgs_(["--allow-dangerously-skip-permissions"]).allow_bypass, true);
  assert.equal(ParseArgs_(["--no-session-persistence"]).no_session_persistence, true);
});

test("CreateInputParser_：普通文本、回车、方向键、Ctrl 键、Shift+Tab", () => {
  const p = CreateInputParser_();
  assert.deepEqual(p.Feed("hello"), [{ type: "text", text: "hello" }]);
  assert.deepEqual(p.Feed("\r"), [{ type: "submit" }]);
  assert.deepEqual(p.Feed("\x1b[A\x1b[B\x1b[C\x1b[D"), [{ type: "up" }, { type: "down" }, { type: "right" }, { type: "left" }]);
  assert.deepEqual(p.Feed("\x1b[Z"), [{ type: "shift-tab" }]);
  assert.deepEqual(p.Feed("\x1b[3~"), [{ type: "delete" }]);
  assert.deepEqual(p.Feed("\x7f\x03\x04\x15"), [{ type: "backspace" }, { type: "ctrl-c" }, { type: "ctrl-d" }, { type: "ctrl-u" }]);
  assert.deepEqual(p.Feed("\x1b"), [{ type: "escape" }]);
  assert.deepEqual(p.Feed("1"), [{ type: "text", text: "1" }]);
});

test("CreateInputParser_：括号粘贴跨 chunk，内部回车不提交", () => {
  const p = CreateInputParser_();
  const ev1 = p.Feed("\x1b[200~line1\n");
  assert.equal(ev1.some((e) => e.type === "submit"), false);
  const ev2 = p.Feed("line2\x1b[201~");
  const text = [...ev1, ...ev2].filter((e) => e.type === "text").map((e) => e.text).join("");
  assert.equal(text, "line1\nline2");
  assert.deepEqual(p.Feed("\r"), [{ type: "submit" }]);
});

test("CliSessionStore：创建/追加/恢复/continue/回滚", () => {
  const tmp = MakeTempDir_();
  try {
    const sessions_dir = join(tmp.dir, "sessions");
    const store = new CliSessionStore({ sessions_dir });
    const info = store.Create({ id: "sess-1", cwd: tmp.dir, model: "m1", effort: "high", thinking: "enabled" });
    assert.equal(info.id, "sess-1");
    assert.equal(info.resumed, false);
    store.AppendMessage({ role: "user", content: "hi" });
    store.AppendMessage({ role: "assistant", content: [{ type: "text", text: "hello" }] });
    store.UpdateMeta({ model: "m2", usage: { it: 10, ot: 5, cost: 0.001, turns: 1 } });

    const file = store.FilePath();
    assert.ok(existsSync(file));
    const loaded = LoadSessionFile_(file);
    assert.equal(loaded.messages.length, 2);
    assert.equal(loaded.meta.model, "m2");
    assert.equal(loaded.meta.usage.it, 10);

    const store2 = new CliSessionStore({ sessions_dir });
    const res = store2.Resume("sess-1");
    assert.equal(res.resumed, true);
    assert.equal(store2.GetMessages().length, 2);
    // 新建同 id 且文件已存在时加载续用
    const store3 = new CliSessionStore({ sessions_dir });
    const again = store3.Create({ id: "sess-1", cwd: tmp.dir });
    assert.equal(again.resumed, true);

    store2.AppendMessage({ role: "user", content: "third" });
    store2.RollbackTo(2);
    assert.equal(store2.GetMessages().length, 2);
    assert.equal(LoadSessionFile_(file).messages.length, 2);

    // continue 按 cwd 找最近会话
    const found = FindLatestSessionForCwd_(sessions_dir, tmp.dir);
    assert.equal(found.meta.id, "sess-1");
    assert.equal(FindLatestSessionForCwd_(sessions_dir, join(tmp.dir, "other")), null);
    assert.equal(IsSafeSessionId_("../evil"), false);
    assert.equal(IsSafeSessionId_("abc_123"), true);
  } finally { tmp.Cleanup(); }
});

test("CliSessionStore：no persistence 不落盘", () => {
  const tmp = MakeTempDir_();
  try {
    const sessions_dir = join(tmp.dir, "sessions");
    const store = new CliSessionStore({ sessions_dir, persistence: false });
    store.Create({ id: "mem-1", cwd: tmp.dir });
    store.AppendMessage({ role: "user", content: "x" });
    assert.equal(store.GetMessages().length, 1);
    assert.equal(existsSync(join(sessions_dir, "mem-1.jsonl")), false);
  } finally { tmp.Cleanup(); }
});
