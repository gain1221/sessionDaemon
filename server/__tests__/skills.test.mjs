// sessionDae/server/__tests__/skills.test.mjs
// 应用自有技能服务：路径解析、frontmatter/正文解析、目录扫描、提示词、参数替换与调用文本。

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  ResolveSkillsPaths_,
  ParseSkillFrontmatter_,
  ParseSkillFile_,
  ListSkills_,
  FindSkill_,
  BuildSkillsPrompt_,
  ParseArgumentString_,
  SubstituteSkillArguments_,
  BuildSkillInvocation_,
  PrepareSkillsDir_,
  SKILL_FILE_MAX_BYTES,
  SKILLS_MAX_COUNT,
} from "../services/skills.mjs";

function MakeTmp_(prefix = "sessionDae-skills-test-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return {
    dir,
    WriteSkill(rel, content, filename = "SKILL.md") {
      const d = join(dir, rel);
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, filename), content, "utf8");
      return d;
    },
    Cleanup() {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort */ }
    },
  };
}

test("ResolveSkillsPaths_：SESSIONDAE_SKILLS_DIR > config.skills_dir > <data_dir>/skills", () => {
  const data = resolve("/tmp/data");
  assert.deepEqual(
    ResolveSkillsPaths_({ data_dir: "/tmp/data" }, {}),
    { data_dir: data, skills_dir: join(data, "skills") },
  );
  assert.equal(
    ResolveSkillsPaths_({ data_dir: "/tmp/data", skills_dir: "/tmp/custom" }, {}).skills_dir,
    resolve("/tmp/custom"),
  );
  assert.equal(
    ResolveSkillsPaths_({ data_dir: "/tmp/data", skills_dir: "/tmp/custom" }, { SESSIONDAE_SKILLS_DIR: "/tmp/env" }).skills_dir,
    resolve("/tmp/env"),
  );
  const home = ResolveSkillsPaths_({ effective_home: "/tmp/home" }, {});
  const home_dir = resolve("/tmp/home");
  assert.equal(home.data_dir, join(home_dir, ".sessionDae"));
  assert.equal(home.skills_dir, join(home_dir, ".sessionDae", "skills"));
});

test("ParseSkillFrontmatter_：普通键值/引号/注释/块标量/BOM/无 frontmatter", () => {
  const plain = ParseSkillFrontmatter_("\uFEFF---\nname: \"demo\"\ndescription: 演示 # 行内注释\n---\n正文内容\n");
  assert.equal(plain.frontmatter.name, "demo");
  assert.equal(plain.frontmatter.description, "演示");
  assert.equal(plain.body, "正文内容");

  const block = ParseSkillFrontmatter_([
    "---",
    "name: folded",
    "description: >",
    "  第一段",
    "  第二段",
    "---",
    "body",
  ].join("\n"));
  assert.equal(block.frontmatter.description, "第一段 第二段");
  assert.equal(block.body, "body");

  const literal = ParseSkillFrontmatter_([
    "---",
    "description: |",
    "  line1",
    "  line2",
    "---",
    "hey",
  ].join("\n"));
  assert.equal(literal.frontmatter.description, "line1\nline2");

  const none = ParseSkillFrontmatter_("只有正文\n第二行");
  assert.deepEqual(none.frontmatter, {});
  assert.equal(none.body, "只有正文\n第二行");

  const single = ParseSkillFrontmatter_("---\nname: 'x'\n---\n");
  assert.equal(single.frontmatter.name, "x");
  assert.equal(single.body, "");

  // 非 YAML 的列表式 frontmatter 行被忽略但正文仍解析
  const listy = ParseSkillFrontmatter_("---\nname: listy\nlist:\n  - a\n  - b\n---\n正文");
  assert.equal(listy.frontmatter.name, "listy");
  assert.equal(listy.body, "正文");
});

test("ParseSkillFile_：字段解析、名称/描述兜底、超限与缺失返回 null", () => {
  const tmp = MakeTmp_();
  try {
    const content = [
      "---",
      "description: 演示描述",
      "when_to_use: 当演示时",
      "allowed-tools: Read, Grep, Bash(git:*)",
      "argument-hint: <主题> <范围>",
      "arguments: topic scope",
      "user-invocable: false",
      "disable-model-invocation: true",
      "context: fork",
      "agent: reviewer",
      "model: sonnet",
      "effort: high",
      "shell: bash",
      "paths: src/**,docs/**",
      "---",
      "# 标题",
      "正文 $ARGUMENTS",
    ].join("\n");
    const dir = tmp.WriteSkill("my-dir", content);
    const skill = ParseSkillFile_(join(dir, "SKILL.md"));
    assert.equal(skill.name, "my-dir", "缺省 name 时取目录名");
    assert.equal(ParseSkillFile_(join(dir, "SKILL.md"), "fallback").name, "fallback", "显式 fallback_name 优先于目录名");
    assert.equal(skill.description, "演示描述");
    assert.equal(skill.when_to_use, "当演示时");
    assert.deepEqual(skill.allowed_tools, ["Read", "Grep", "Bash(git:*)"]);
    assert.equal(skill.argument_hint, "<主题> <范围>");
    assert.deepEqual(skill.arguments, ["topic", "scope"]);
    assert.equal(skill.user_invocable, false);
    assert.equal(skill.disable_model_invocation, true);
    assert.equal(skill.context, "fork");
    assert.equal(skill.agent, "reviewer");
    assert.equal(skill.model, "sonnet");
    assert.equal(skill.effort, "high");
    assert.equal(skill.shell, "bash");
    assert.deepEqual(skill.paths, ["src/**", "docs/**"]);
    assert.match(skill.body, /正文 \$ARGUMENTS/);
    assert.equal(skill.dir, dir);

    // 无 frontmatter：名称用目录名，描述取正文第一行
    const d2 = tmp.WriteSkill("plain", "# 第一行标题\n\n更多说明");
    const plain = ParseSkillFile_(join(d2, "SKILL.md"));
    assert.equal(plain.name, "plain");
    assert.equal(plain.description, "第一行标题");
    assert.equal(plain.user_invocable, true);
    assert.equal(plain.disable_model_invocation, false);

    // 显式 name 优先于目录名
    const d3 = tmp.WriteSkill("dir-name", "---\nname: explicit-name\ndescription: d\n---\nbody");
    assert.equal(ParseSkillFile_(join(d3, "SKILL.md"), "fallback").name, "explicit-name");

    // 超过大小上限 / 文件不存在 → null
    const big = tmp.WriteSkill("big", "---\nname: big\n---\n" + "x".repeat(SKILL_FILE_MAX_BYTES + 10));
    assert.equal(ParseSkillFile_(join(big, "SKILL.md")), null);
    assert.equal(ParseSkillFile_(join(tmp.dir, "missing", "SKILL.md")), null);
  } finally {
    tmp.Cleanup();
  }
});

test("ListSkills_：扫描/排序/跳过隐藏与无效/大小写文件名/去重/数量上限", () => {
  const tmp = MakeTmp_();
  try {
    assert.deepEqual(ListSkills_(join(tmp.dir, "does-not-exist")), []);
    assert.deepEqual(ListSkills_(""), []);

    tmp.WriteSkill("b-skill", "---\nname: beta\ndescription: B\n---\nB body");
    tmp.WriteSkill("a-skill", "---\nname: alpha\ndescription: A\n---\nA body");
    // 小写 skill.md 也支持
    tmp.WriteSkill("c-skill", "---\nname: gamma\ndescription: C\n---\nC body", "skill.md");
    // 隐藏目录/无 SKILL.md 目录/普通文件/重复 name
    tmp.WriteSkill(".hidden", "---\nname: hidden\ndescription: H\n---\nbody");
    mkdirSync(join(tmp.dir, "empty-dir"), { recursive: true });
    writeFileSync(join(tmp.dir, "loose-file.md"), "not a dir", "utf8");
    tmp.WriteSkill("dup", "---\nname: alpha\ndescription: duplicate\n---\ndup body");
    // 超大文件跳过
    tmp.WriteSkill("too-big", "---\nname: toobig\n---\n" + "z".repeat(SKILL_FILE_MAX_BYTES + 5));

    const list = ListSkills_(tmp.dir);
    assert.deepEqual(list.map((s) => s.name), ["alpha", "beta", "gamma"]);
    assert.equal(list[0].description, "A", "重复 name 保留排序靠前目录的版本");

    const limited = ListSkills_(tmp.dir, { max_skills: 2 });
    assert.deepEqual(limited.map((s) => s.name), ["alpha", "beta"]);
    assert.ok(SKILLS_MAX_COUNT >= 1);
  } finally {
    tmp.Cleanup();
  }
});

test("FindSkill_：精确 → 大小写不敏感 → null", () => {
  const skills = [
    { name: "Demo", description: "d" },
    { name: "demo", description: "lower" },
    { name: "other", description: "o" },
  ];
  assert.equal(FindSkill_(skills, "Demo").description, "d");
  assert.equal(FindSkill_(skills, "demo").description, "lower");
  assert.equal(FindSkill_(skills, "OTHER").name, "other");
  assert.equal(FindSkill_(skills, "missing"), null);
  assert.equal(FindSkill_(skills, ""), null);
  assert.equal(FindSkill_(null, "x"), null);
});

test("BuildSkillsPrompt_：只列模型可调用技能、描述截断、无技能返回空串", () => {
  assert.equal(BuildSkillsPrompt_([]), "");
  assert.equal(BuildSkillsPrompt_(null), "");
  assert.equal(BuildSkillsPrompt_([{ name: "manual", description: "d", disable_model_invocation: true }]), "");

  const long = "长".repeat(400);
  const prompt = BuildSkillsPrompt_([
    { name: "demo", description: "演示", when_to_use: "需要时" },
    { name: "manual", description: "手动", disable_model_invocation: true },
    { name: "long", description: long },
  ]);
  assert.match(prompt, /## 可用技能（Skills）/);
  assert.match(prompt, /`demo`: 演示 - 需要时/);
  assert.match(prompt, /`Skill` 工具/);
  assert.doesNotMatch(prompt, /manual/);
  assert.ok(prompt.includes("长".repeat(249) + "…"));
  assert.ok(!prompt.includes("长".repeat(250)), "描述应截断到 250 字符以内");
});

test("ParseArgumentString_ / SubstituteSkillArguments_：位置参数、命名参数与兜底追加", () => {
  assert.deepEqual(ParseArgumentString_('"hello world" \'a b\' c\\ d'), ["hello world", "a b", "c d"]);
  assert.deepEqual(ParseArgumentString_(""), []);
  assert.deepEqual(ParseArgumentString_("  one   two  "), ["one", "two"]);

  const tpl = "全部=$ARGUMENTS 首个=$ARGUMENTS[0] 第二=$1 第三=$2 命名=$topic/$scope";
  const out = SubstituteSkillArguments_(tpl, "Alpha Beta Gamma", ["topic", "scope"]);
  assert.match(out, /全部=Alpha Beta Gamma/);
  assert.match(out, /首个=Alpha/);
  assert.match(out, /第二=Beta/);
  assert.match(out, /第三=Gamma/);
  assert.match(out, /命名=Alpha\/Beta/);

  const no_placeholder = SubstituteSkillArguments_("只有正文", "参数内容");
  assert.equal(no_placeholder, "只有正文\n\nARGUMENTS: 参数内容");
  assert.equal(SubstituteSkillArguments_("只有正文", "参数内容", [], false), "只有正文");
  assert.equal(SubstituteSkillArguments_("只有正文 $ARGUMENTS", undefined), "只有正文 $ARGUMENTS");
});

test("BuildSkillInvocation_：目录/变量替换与会话 id；PrepareSkillsDir_ 创建并扫描", () => {
  const tmp = MakeTmp_();
  try {
    const dir = tmp.WriteSkill("demo", [
      "---",
      "name: demo",
      "description: 演示技能",
      "arguments: topic",
      "---",
      "处理 $topic，参数 $ARGUMENTS，目录 ${CLAUDE_SKILL_DIR}，会话 ${CLAUDE_SESSION_ID}。",
    ].join("\n"));
    const skill = ParseSkillFile_(join(dir, "SKILL.md"));
    const text = BuildSkillInvocation_(skill, { args: "主题A", session_id: "sess-9" });
    assert.match(text, new RegExp(`^Base directory for this skill: ${dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.match(text, /# Skill: demo/);
    assert.match(text, /> 演示技能/);
    assert.match(text, /处理 主题A，参数 主题A，/);
    assert.match(text, /会话 sess-9。/);
    assert.ok(text.includes(dir.replace(/\\/g, "/")));
    assert.throws(() => BuildSkillInvocation_(null), /技能不存在/);

    // PrepareSkillsDir_：不存在时创建空目录，之后可被扫描
    const fresh = join(tmp.dir, "fresh", "skills");
    const prepared = PrepareSkillsDir_({ skills_dir: fresh }, {});
    assert.equal(prepared.skills_dir, fresh);
    assert.equal(existsSync(fresh), true);
    assert.deepEqual(prepared.skills, []);

    // 使用临时环境变量指向已有技能目录，解析到技能列表
    const prepared2 = PrepareSkillsDir_({ data_dir: join(tmp.dir, "fresh") }, { SESSIONDAE_SKILLS_DIR: tmp.dir });
    assert.equal(prepared2.skills_dir, tmp.dir);
    assert.deepEqual(prepared2.skills.map((s) => s.name), ["demo"]);

    // 只读扫描：不改写技能文件
    const before = ParseSkillFile_(join(dir, "SKILL.md"));
    ListSkills_(tmp.dir);
    assert.deepEqual(ParseSkillFile_(join(dir, "SKILL.md")), before);

    // 不可读目录/文件不应抛出
    if (process.platform !== "win32") {
      const unreadable = join(tmp.dir, "unreadable");
      mkdirSync(unreadable, { recursive: true });
      chmodSync(unreadable, 0o000);
      try {
        assert.ok(Array.isArray(ListSkills_(unreadable)));
      } finally {
        chmodSync(unreadable, 0o755);
      }
    }
  } finally {
    tmp.Cleanup();
  }
});
