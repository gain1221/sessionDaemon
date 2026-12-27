// sessionDae/tools/mock-cli/agent-tools.test.mjs
// 内置桥接 CLI 的本地工具层：真实文件读写/编辑/搜索 + 只读模式约束。

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ExecuteTool_,
  DetectShell_,
  IsReadOnlyBashCommand_,
  GlobToRegExp_,
  BuildSystemPrompt_,
  ExpandToolPath_,
  BuildToolDefinitions_,
  LoadMockSkills_,
  ResolveSkillsDir_,
  SKILL_TOOL_DEFINITION,
  TOOL_DEFINITIONS,
} from "./agent-tools.mjs";

test("工具：Write → Read → Edit → Glob → Grep → Bash 真实操作工作目录", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sessionDae-agent-tools-"));
  const opts = { cwd: dir, shell: DetectShell_() };
  try {
    await ExecuteTool_("Write", { file_path: "note.txt", content: "hello world\nsecond line\n" }, opts);
    assert.equal(readFileSync(join(dir, "note.txt"), "utf8"), "hello world\nsecond line\n");

    const read1 = await ExecuteTool_("Read", { file_path: "note.txt" }, opts);
    assert.match(read1, /1\thello world/);
    assert.match(read1, /2\tsecond line/);
    const read2 = await ExecuteTool_("Read", { file_path: "note.txt", offset: 2, limit: 1 }, opts);
    assert.match(read2, /2\tsecond line/);
    assert.doesNotMatch(read2, /hello world/);

    await ExecuteTool_("Edit", { file_path: "note.txt", old_string: "world", new_string: "sessionDae" }, opts);
    assert.match(readFileSync(join(dir, "note.txt"), "utf8"), /hello sessionDae/);

    await ExecuteTool_("Write", { file_path: "src/app.js", content: "export const answer = 42;\n" }, opts);
    const glob = await ExecuteTool_("Glob", { pattern: "**/*.js" }, opts);
    assert.match(glob, /src[\\/]app\.js/);
    const grep = await ExecuteTool_("Grep", { pattern: "answer\\s*=\\s*\\d+", glob: "**/*.js" }, opts);
    assert.match(grep, /src\/app\.js:1:export const answer = 42;/);
    const grep_files = await ExecuteTool_("Grep", { pattern: "answer", output_mode: "files_with_matches" }, opts);
    assert.match(grep_files, /src\/app\.js/);

    const bash = await ExecuteTool_("Bash", { command: "echo agent-tool-ok" }, opts);
    assert.match(bash, /agent-tool-ok/);

    await assert.rejects(
      () => ExecuteTool_("Edit", { file_path: "note.txt", old_string: "nope", new_string: "x" }, opts),
      /找不到 old_string/,
    );
    writeFileSync(join(dir, "dup.txt"), "a a a", "utf8");
    await assert.rejects(
      () => ExecuteTool_("Edit", { file_path: "dup.txt", old_string: "a", new_string: "b" }, opts),
      /出现了 3 次/,
    );
    await ExecuteTool_("Edit", { file_path: "dup.txt", old_string: "a", new_string: "b", replace_all: true }, opts);
    assert.equal(readFileSync(join(dir, "dup.txt"), "utf8"), "b b b");

    await assert.rejects(() => ExecuteTool_("Read", { file_path: "missing.txt" }, opts), /文件不存在/);
    await assert.rejects(() => ExecuteTool_("Nope", {}, opts), /未知工具/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("只读模式：禁止写文件与写操作命令，只读命令放行", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sessionDae-agent-ro-"));
  writeFileSync(join(dir, "a.txt"), "content\n", "utf8");
  const opts = { cwd: dir, shell: DetectShell_(), read_only: true };
  try {
    await assert.rejects(() => ExecuteTool_("Write", { file_path: "b.txt", content: "x" }, opts), /只读模式/);
    await assert.rejects(() => ExecuteTool_("Edit", { file_path: "a.txt", old_string: "content", new_string: "x" }, opts), /只读模式/);
    await assert.rejects(() => ExecuteTool_("Bash", { command: "echo hi > x.txt" }, opts), /只读模式/);
    const out = await ExecuteTool_("Read", { file_path: "a.txt" }, opts);
    assert.match(out, /content/);
    assert.equal(IsReadOnlyBashCommand_("ls -la && grep -n content a.txt"), true);
    assert.equal(IsReadOnlyBashCommand_("git log --oneline -5 | head"), true);
    assert.equal(IsReadOnlyBashCommand_("git commit -m x"), false);
    assert.equal(IsReadOnlyBashCommand_("rm -rf x"), false);
    assert.equal(IsReadOnlyBashCommand_("find . -delete"), false);
    assert.equal(IsReadOnlyBashCommand_("echo $(whoami)"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GlobToRegExp_ / ExpandToolPath_ / BuildSystemPrompt_", () => {
  assert.equal(GlobToRegExp_("**/*.js").test("a.js"), true);
  assert.equal(GlobToRegExp_("**/*.js").test("src/app.js"), true);
  assert.equal(GlobToRegExp_("src/*.ts").test("src/a.ts"), true);
  assert.equal(GlobToRegExp_("src/*.ts").test("src/a/b.ts"), false);

  const cwd = process.platform === "win32" ? "C:\\proj" : "/proj";
  const rel = ExpandToolPath_("src/a.ts", cwd);
  assert.ok(rel.endsWith(process.platform === "win32" ? "src\\a.ts" : "src/a.ts"));
  if (process.platform === "win32") assert.equal(ExpandToolPath_("/c/Code/x.txt", cwd), "C:\\Code\\x.txt");

  const prompt = BuildSystemPrompt_(
    { append_system_prompt: "只读约束 X", add_dirs: ["C:/extra"] },
    "C:/proj",
    { kind: "bash", file: "bash" },
    "win32",
  );
  assert.match(prompt, /当前工作目录：C:\/proj/);
  assert.match(prompt, /Windows/);
  assert.match(prompt, /Bash、Read、Write、Edit、Glob、Grep/);
  assert.match(prompt, /只读约束 X/);
  assert.match(prompt, /C:\/extra/);
});

test("skills：按需加载技能目录、提示词与 Skill 工具（无技能时行为不变）", async () => {
  const root = mkdtempSync(join(tmpdir(), "sessionDae-mock-skills-"));
  const skills_dir = join(root, "skills");
  const demo_dir = join(skills_dir, "demo");
  mkdirSync(join(demo_dir, "reference"), { recursive: true });
  writeFileSync(join(demo_dir, "reference", "extra.md"), "参考资料内容", "utf8");
  writeFileSync(join(demo_dir, "SKILL.md"), [
    "---",
    "name: demo",
    "description: 演示技能描述",
    "when_to_use: 当用户要求演示时",
    "argument-hint: <主题>",
    "---",
    "按 $ARGUMENTS 执行演示步骤，技能目录 ${CLAUDE_SKILL_DIR}。",
  ].join("\n"), "utf8");
  const hidden_dir = join(skills_dir, "hidden");
  mkdirSync(hidden_dir, { recursive: true });
  writeFileSync(join(hidden_dir, "SKILL.md"), "---\nname: hidden\ndescription: 仅手动\ndisable-model-invocation: true\n---\n手动技能正文", "utf8");
  const env = { SESSIONDAE_SKILLS_DIR: skills_dir, SESSIONDAE_WEB_DATA_DIR: join(root, "data") };
  try {
    assert.equal(ResolveSkillsDir_(env), skills_dir);
    assert.equal(ResolveSkillsDir_({ SESSIONDAE_WEB_DATA_DIR: join(root, "data") }), join(root, "data", "skills"));

    const skills = LoadMockSkills_(env);
    assert.equal(skills.length, 2);
    assert.ok(skills.some((s) => s.name === "demo"));
    assert.ok(skills.some((s) => s.name === "hidden"));

    // 无模型可调用技能：工具定义数组保持原样，提示词不含技能段
    assert.equal(BuildToolDefinitions_([]), TOOL_DEFINITIONS);
    assert.equal(BuildToolDefinitions_([skills.find((s) => s.name === "hidden")]), TOOL_DEFINITIONS);
    const no_skill_prompt = BuildSystemPrompt_({}, root, { kind: "bash", file: "bash" }, process.platform);
    assert.doesNotMatch(no_skill_prompt, /技能（skills）/);
    assert.equal(no_skill_prompt.includes("Skill"), false);

    // 有模型可调用技能：追加 Skill 工具 + 技能清单（禁用模型调用的技能不出现在清单）
    const defs = BuildToolDefinitions_(skills);
    assert.equal(defs.length, TOOL_DEFINITIONS.length + 1);
    assert.equal(defs[defs.length - 1].name, "Skill");
    assert.deepEqual(defs[defs.length - 1], SKILL_TOOL_DEFINITION);
    const with_skill_prompt = BuildSystemPrompt_({}, root, { kind: "bash", file: "bash" }, process.platform, { skills });
    assert.match(with_skill_prompt, /demo/);
    assert.match(with_skill_prompt, /演示技能描述/);
    assert.doesNotMatch(with_skill_prompt, /hidden/);
    assert.match(with_skill_prompt, /Skill/);

    // Skill 工具：返回目录 + 描述 + 正文，替换参数与技能目录变量
    const opts = { cwd: root, shell: DetectShell_(), skills, session_id: "sess-1" };
    const out = await ExecuteTool_("Skill", { skill: "demo", args: "主题A" }, opts);
    assert.match(out, new RegExp(`Base directory for this skill: ${demo_dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.match(out, /演示技能描述/);
    assert.match(out, /按 主题A 执行演示步骤/);
    assert.ok(out.includes(demo_dir));

    await assert.rejects(() => ExecuteTool_("Skill", { skill: "nope" }, opts), /未找到技能/);
    await assert.rejects(() => ExecuteTool_("Skill", { skill: "hidden" }, opts), /禁用模型调用/);
    await assert.rejects(() => ExecuteTool_("Skill", { skill: "demo" }, { ...opts, skills: [] }), /没有可用技能/);

    // btw 只读模式允许 Skill，仍拒绝写操作
    const ro = { ...opts, read_only: true };
    const ro_out = await ExecuteTool_("Skill", { skill: "demo", args: "只读" }, ro);
    assert.match(ro_out, /只读/);
    await assert.rejects(() => ExecuteTool_("Write", { file_path: "x.txt", content: "x" }, ro), /只读模式/);
    await assert.rejects(() => ExecuteTool_("Bash", { command: "echo hi > x.txt" }, ro), /只读模式/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
