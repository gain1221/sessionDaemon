// sessionDae/cli/__tests__/suggestions.test.mjs
// 斜杠命令补全纯函数：候选匹配/排序、ghost 后缀与补全文本。

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SLASH_COMMANDS_,
  CommandSuggestions_,
  GhostSuffix_,
  CompleteCommandText_,
} from "../src/ui/suggestions.mjs";

const names_ = (items) => items.map((it) => it.name);

test("命令清单：13 条内置斜杠命令，均含 name/description", () => {
  assert.equal(SLASH_COMMANDS_.length, 13);
  for (const cmd of SLASH_COMMANDS_) {
    assert.ok(cmd.name && typeof cmd.name === "string");
    assert.ok(cmd.description && typeof cmd.description === "string");
    assert.equal(typeof cmd.args, "string");
  }
});

test("前缀补全：/eff → /effort，/com → /compact", () => {
  const eff = CommandSuggestions_("/eff");
  assert.equal(eff[0]?.name, "effort");
  assert.equal(eff[0]?.args, "[level]");
  assert.equal(GhostSuffix_(eff, "eff"), "ort");

  const com = CommandSuggestions_("/com");
  assert.equal(com[0]?.name, "compact");
  assert.equal(GhostSuffix_(com, "com"), "pact");
});

test("同前缀候选按名称长度排序：/c → /cost /clear /compact", () => {
  const names = names_(CommandSuggestions_("/c"));
  // 前缀匹配层内名称更短者优先；描述匹配（如「退出 CLI」）排在更后的层级
  assert.deepEqual(names.slice(0, 3), ["cost", "clear", "compact"]);
  for (const extra of names.slice(3)) {
    assert.ok(["exit", "quit"].includes(extra), `意外候选 ${extra}`);
  }
});

test("大小写不敏感：/EFF 命中 /effort", () => {
  const items = CommandSuggestions_("/EFF");
  assert.equal(items[0]?.name, "effort");
  assert.equal(GhostSuffix_(items, "EFF"), "ort");
});

test("描述匹配：/历史 包含 /clear 与 /compact", () => {
  const names = names_(CommandSuggestions_("/历史"));
  assert.ok(names.includes("clear"));
  assert.ok(names.includes("compact"));
});

test("子序列匹配：/cmpt 命中 /compact 且无 ghost（非前缀）", () => {
  const items = CommandSuggestions_("/cmpt");
  assert.ok(names_(items).includes("compact"));
  assert.equal(GhostSuffix_(items, "cmpt"), "");
});

test("带参数、非斜杠、无匹配输入不给出候选", () => {
  assert.deepEqual(CommandSuggestions_("/effort high"), []);
  assert.deepEqual(CommandSuggestions_("hello"), []);
  assert.deepEqual(CommandSuggestions_("/zzzz"), []);
  assert.deepEqual(CommandSuggestions_(""), []);
  assert.deepEqual(CommandSuggestions_(null), []);
});

test("空查询 /：返回全部 13 条且 /help 置顶，其余按字母序", () => {
  const items = CommandSuggestions_("/");
  assert.equal(items.length, 13);
  assert.equal(items[0]?.name, "help");
  const rest = names_(items.slice(1));
  assert.deepEqual(rest, rest.slice().sort((a, b) => a.localeCompare(b)));
  assert.equal(GhostSuffix_(items, ""), "");
});

test("ghost 仅在首项为前缀时给出；CompleteCommandText_ 带尾随空格", () => {
  // /le 只按子序列命中 clear，首项非前缀 → 无 ghost
  const le = CommandSuggestions_("/le");
  if (le.length > 0) assert.equal(GhostSuffix_(le, "le"), "");
  assert.equal(GhostSuffix_([], "eff"), "");
  assert.equal(CompleteCommandText_("effort"), "/effort ");
  assert.equal(CompleteCommandText_("/compact"), "/compact ");
  assert.equal(CompleteCommandText_(""), "/ ");
});
