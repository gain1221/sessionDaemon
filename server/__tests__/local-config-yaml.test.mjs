// sessionDae/server/__tests__/local-config-yaml.test.mjs
// 零依赖 YAML 子集解析/序列化：映射、序列、嵌套、引号、注释、flow、块标量、往返。

import { test } from "node:test";
import assert from "node:assert/strict";
import { ParseYaml_, StringifyYaml_ } from "../services/local-config-yaml.mjs";

test("ParseYaml_：映射/序列/嵌套/引号/注释/flow/标量类型", () => {
  const parsed = ParseYaml_(`# 注释
version: 1
source: manual
base_url: https://api.example.com/anthropic   # 行尾注释
api_key: "sk-:# not comment"
single: 'it''s ok'
empty:
enabled: true
disabled: false
nothing: null
tilde: ~
float: 0.5
models:
  - m1
  - "m2[1M]"
  - 'm3'
inline: [a, "b c", 3]
obj: {x: 1, y: "z"}
nested:
  child:
    key: value
  list:
    - name: first
      value: 1
    - name: second
folded: >
  hello
  world
literal: |
  line1
  line2
`);
  assert.equal(parsed.version, 1);
  assert.equal(parsed.source, "manual");
  assert.equal(parsed.base_url, "https://api.example.com/anthropic");
  assert.equal(parsed.api_key, "sk-:# not comment");
  assert.equal(parsed.single, "it's ok");
  assert.equal(parsed.empty, null);
  assert.equal(parsed.enabled, true);
  assert.equal(parsed.disabled, false);
  assert.equal(parsed.nothing, null);
  assert.equal(parsed.tilde, null);
  assert.equal(parsed.float, 0.5);
  assert.deepEqual(parsed.models, ["m1", "m2[1M]", "m3"]);
  assert.deepEqual(parsed.inline, ["a", "b c", 3]);
  assert.deepEqual(parsed.obj, { x: 1, y: "z" });
  assert.deepEqual(parsed.nested, { child: { key: "value" }, list: [{ name: "first", value: 1 }, { name: "second" }] });
  assert.equal(parsed.folded, "hello world");
  assert.equal(parsed.literal, "line1\nline2");
});

test("ParseYaml_：JSON 内容兼容、BOM、非法输入抛错", () => {
  assert.deepEqual(ParseYaml_("\uFEFF{\"a\":1,\"b\":[2,3]}"), { a: 1, b: [2, 3] });
  assert.deepEqual(ParseYaml_("[1, 2]"), [1, 2]);
  assert.throws(() => ParseYaml_(""), /为空/);
  assert.throws(() => ParseYaml_("# only comment"), /为空/);
  assert.throws(() => ParseYaml_("bad line without colon"), /格式无效/);
  assert.throws(() => ParseYaml_("a: 1\n  b: 2\n c: 3"), /缩进|结构/);
  assert.throws(() => ParseYaml_("a:\n\t- tab"), /Tab/);
});

test("StringifyYaml_：特殊字符/数组/嵌套对象往返解析一致", () => {
  const obj = {
    version: 1,
    source: "claude",
    base_url: "https://gw.example.com/anthropic",
    api_key: "sk-:# with spaces and ünïcode",
    bool_like: "true",
    num_like: "123",
    empty_string: "",
    dash: "-leading",
    model: "m[1M]",
    models: ["m[1M]", "m-2", "a:b"],
    nested: { a: true, b: [1, "x"], empty_obj: {}, empty_arr: [] },
  };
  const text = StringifyYaml_(obj);
  assert.ok(text.endsWith("\n"));
  const back = ParseYaml_(text);
  assert.deepEqual(back, obj);
  // 字符串值被引号保护，不会被误读为布尔/数字
  assert.match(text, /bool_like: "true"/);
  assert.match(text, /num_like: "123"/);
  assert.match(text, /^api_key: /m);
});
