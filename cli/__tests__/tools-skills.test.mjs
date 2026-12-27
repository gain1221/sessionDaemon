// sessionDae/cli/__tests__/tools-skills.test.mjs
// 技能解析/加载、工具实现与权限策略单测。

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ListSkills_,
  ParseSkillFile_,
  BuildSkillsPrompt_,
  BuildSkillInvocation_,
  FindSkill_,
  SubstituteSkillArguments_,
  PrepareSkillsDir_,
} from "../../server/services/skills.mjs";
import {
  BuildToolDefinitions_,
  ExecuteTool_,
  BASE_TOOL_DEFINITIONS,
} from "../src/tools/registry.mjs";
import { PermissionManager, RuleMatches_ } from "../src/tools/permissions.mjs";
import { NormalizeRoots_, IsWithinAnyRoot_, ExpandPath_ } from "../src/tools/paths.mjs";
import { IsReadOnlyBashCommand_ } from "../src/tools/bash.mjs";
import { MakeTempDir_ } from "./helpers.mjs";

test("skills：解析 frontmatter、列表、提示词（禁用模型调用不列出）", () => {
  const tmp = MakeTempDir_();
  try {
    tmp.WriteSkill("review", [
      "---",
      "name: review",
      "description: 代码审查流程",
      "when_to_use: 用户要求 review 代码时",
      "allowed-tools: Read, Grep",
      "argument-hint: \"[branch]\"",
      "arguments: target",
      "---",
      "",
      "# Review",
      "检查 $target",
    ].join("\n"));
    tmp.WriteSkill("plain", "直接写步骤即可。\n第二行");
    tmp.WriteSkill("hidden", "---\nname: hidden\ndescription: 仅手动\ndisable-model-invocation: true\n---\n手动使用");
    mkdirSync(join(tmp.dir, "skills", "broken"), { recursive: true });
    mkdirSync(join(tmp.dir, "skills", ".secret"), { recursive: true });
    writeFileSync(join(tmp.dir, "skills", ".secret", "SKILL.md"), "---\nname: secret\ndescription: x\n---\nbody", "utf8");

    const list = ListSkills_(join(tmp.dir, "skills"));
    assert.deepEqual(list.map((s) => s.name).sort(), ["hidden", "plain", "review"]);
    const review = FindSkill_(list, "REVIEW");
    assert.equal(review.description, "代码审查流程");
    assert.equal(review.when_to_use, "用户要求 review 代码时");
    assert.deepEqual(review.allowed_tools, ["Read", "Grep"]);
    assert.deepEqual(review.arguments, ["target"]);
    assert.equal(review.argument_hint, "[branch]");
    const plain = list.find((s) => s.name === "plain");
    assert.equal(plain.description, "直接写步骤即可。");

    const prompt = BuildSkillsPrompt_(list);
    assert.match(prompt, /review/);
    assert.match(prompt, /代码审查流程/);
    assert.match(prompt, /用户要求 review 代码时/);
    assert.ok(!prompt.includes("- `hidden`"), "禁用模型调用的技能不应出现在清单");
    assert.ok(!prompt.includes("SKILL.md"));
  } finally { tmp.Cleanup(); }
});

test("skills：参数/目录变量替换与 Skill 工具调用", async () => {
  const tmp = MakeTempDir_();
  try {
    const dir = tmp.WriteSkill("commit", [
      "---",
      "name: commit",
      "description: 提交代码",
      "arguments: message",
      "---",
      "先看 $1，然后提交：$message；完整：$ARGUMENTS；目录：${CLAUDE_SKILL_DIR}；会话：${CLAUDE_SESSION_ID}",
    ].join("\n"));
    const list = ListSkills_(join(tmp.dir, "skills"));
    const skill = list[0];
    const invocation = BuildSkillInvocation_(skill, { args: "-m 'fix bug' extra", session_id: "sid-9" });
    assert.match(invocation, new RegExp(`Base directory for this skill: ${dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.match(invocation, /先看 fix bug/);
    assert.match(invocation, /然后提交：-m/);
    assert.match(invocation, /完整：-m 'fix bug' extra/);
    assert.ok(invocation.includes(dir.replace(/\\/g, "/")));
    assert.match(invocation, /会话：sid-9/);
    // 无占位符追加 ARGUMENTS
    assert.equal(SubstituteSkillArguments_("无占位", "abc"), "无占位\n\nARGUMENTS: abc");
    assert.equal(SubstituteSkillArguments_("x", undefined), "x");

    const out = await ExecuteTool_("Skill", { skill: "commit", args: "foo" }, {
      cwd: tmp.dir, skills: list, session_id: "s1", permission: new PermissionManager({ mode: "bypassPermissions", roots: [tmp.dir] }),
    });
    assert.match(out, /Base directory/);
    assert.match(out, /完整：foo/);

    await assert.rejects(
      () => ExecuteTool_("Skill", { skill: "nope" }, { cwd: tmp.dir, skills: list }),
      /未找到技能/,
    );
    assert.deepEqual(BuildToolDefinitions_([]), BASE_TOOL_DEFINITIONS);
    assert.ok(BuildToolDefinitions_(list).some((t) => t.name === "Skill"));
  } finally { tmp.Cleanup(); }
});

test("PrepareSkillsDir_：不存在时创建目录；前端无技能时不暴露 Skill 工具", () => {
  const tmp = MakeTempDir_();
  try {
    const out = PrepareSkillsDir_({ data_dir: tmp.dir }, {});
    assert.equal(out.skills_dir, join(tmp.dir, "skills"));
    assert.deepEqual(out.skills, []);
    const disabled_only = [{ name: "x", disable_model_invocation: true }];
    assert.ok(!BuildToolDefinitions_(disabled_only).some((t) => t.name === "Skill"));
  } finally { tmp.Cleanup(); }
});

test("路径边界与只读命令判定", () => {
  const tmp = MakeTempDir_();
  try {
    const extra = join(tmp.dir, "extra");
    mkdirSync(extra, { recursive: true });
    const roots = NormalizeRoots_(tmp.dir, [extra]);
    assert.equal(IsWithinAnyRoot_(join(tmp.dir, "a.txt"), roots), true);
    assert.equal(IsWithinAnyRoot_(join(extra, "b.txt"), roots), true);
    assert.equal(IsWithinAnyRoot_(join(tmp.dir, "../outside.txt"), roots), false);
    assert.equal(ExpandPath_("~/x", tmp.dir).endsWith("x"), true);

    assert.equal(IsReadOnlyBashCommand_("ls -la && git status"), true);
    assert.equal(IsReadOnlyBashCommand_("git diff --stat"), true);
    assert.equal(IsReadOnlyBashCommand_("cat a.txt | grep x"), true);
    assert.equal(IsReadOnlyBashCommand_("echo hi > out.txt"), false);
    assert.equal(IsReadOnlyBashCommand_("rm -rf x"), false);
    assert.equal(IsReadOnlyBashCommand_("git branch -D feature"), false);
    assert.equal(IsReadOnlyBashCommand_("git tag -d v1"), false);
    assert.equal(IsReadOnlyBashCommand_("find . -delete"), false);
    assert.equal(IsReadOnlyBashCommand_("cat $(pwd)/x"), false);
    assert.equal(IsReadOnlyBashCommand_("sed -i 's/a/b/' file"), false);
  } finally { tmp.Cleanup(); }
});

test("PermissionManager：各模式/规则/工作区外/会话始终允许", async () => {
  const tmp = MakeTempDir_();
  try {
    const roots = NormalizeRoots_(tmp.dir, []);
    const asks = [];
    const ask = async (req) => {
      asks.push(req);
      if (req.tool_name === "Write") return { value: "always" };
      if (req.tool_name === "Bash") return { value: "allow" };
      return { value: "deny" };
    };
    const pm = new PermissionManager({ mode: "default", roots, ask, allow_rules: ["Read(allowed/**)"] });
    // 只读命令自动放行
    assert.equal((await pm.AuthorizeTool_("Bash", { command: "ls" }, { cwd: tmp.dir })).allow, true);
    // 写命令需询问（返回 allow）
    assert.equal((await pm.AuthorizeTool_("Bash", { command: "node -v && npm install" }, { cwd: tmp.dir })).allow, true);
    assert.equal(asks.length, 1);
    // 默认模式写文件需要询问（always 后记住）
    assert.equal((await pm.AuthorizeTool_("Write", { file_path: join(tmp.dir, "a.txt") }, { cwd: tmp.dir })).allow, true);
    assert.equal(asks.length, 2);
    assert.equal((await pm.AuthorizeTool_("Write", { file_path: join(tmp.dir, "b.txt") }, { cwd: tmp.dir })).allow, true);
    assert.equal(asks.length, 2, "always 后同会话不再询问");
    // 工作区外读需要询问，拒绝
    const outside = await pm.AuthorizeTool_("Read", { file_path: join(tmp.dir, "..", "x.txt") }, { cwd: tmp.dir });
    assert.equal(outside.allow, false);
    assert.equal(asks.length, 3);
    // deny 规则优先
    const pm2 = new PermissionManager({ mode: "bypassPermissions", roots, deny_rules: ["Bash(rm:*)"] });
    assert.equal((await pm2.AuthorizeTool_("Bash", { command: "rm -rf /" }, { cwd: tmp.dir })).allow, false);
    assert.equal((await pm2.AuthorizeTool_("Bash", { command: "echo ok" }, { cwd: tmp.dir })).allow, true);
    // acceptEdits 允许工作区内编辑，工作区外仍需询问
    const pm3 = new PermissionManager({ mode: "acceptEdits", roots, ask: async () => ({ value: "deny" }) });
    assert.equal((await pm3.AuthorizeTool_("Edit", { file_path: join(tmp.dir, "a.txt") }, { cwd: tmp.dir })).allow, true);
    assert.equal((await pm3.AuthorizeTool_("Edit", { file_path: join(tmp.dir, "..", "a.txt") }, { cwd: tmp.dir })).allow, false);
    assert.equal((await pm3.AuthorizeTool_("Bash", { command: "node x.js" }, { cwd: tmp.dir })).allow, false);
    // plan 模式拒绝写操作
    const pm4 = new PermissionManager({ mode: "plan", roots });
    assert.equal((await pm4.AuthorizeTool_("Write", { file_path: join(tmp.dir, "a.txt") }, { cwd: tmp.dir })).allow, false);
    assert.equal((await pm4.AuthorizeTool_("Bash", { command: "touch x" }, { cwd: tmp.dir })).allow, false);
    assert.equal((await pm4.AuthorizeTool_("Bash", { command: "ls" }, { cwd: tmp.dir })).allow, true);
    // Shift+Tab 切换
    assert.equal(pm4.ToggleBypass_(), "acceptEdits");
    assert.equal(new PermissionManager({ mode: "default", allow_bypass_toggle: true, roots }).ToggleBypass_(), "bypassPermissions");
    // 无 ask（非交互）拒绝需要确认的操作
    const pm5 = new PermissionManager({ mode: "default", roots, ask: null });
    assert.equal((await pm5.AuthorizeTool_("Bash", { command: "npm install" }, { cwd: tmp.dir })).allow, false);
    assert.ok(RuleMatches_("Bash(git diff:*)", "Bash", { command: "git diff HEAD" }));
    assert.ok(!RuleMatches_("Bash(git diff:*)", "Bash", { command: "git status" }));
  } finally { tmp.Cleanup(); }
});

test("dontAsk 模式（隔离会话）：只放行只读/allow 规则，前缀规则不被复合命令与重定向绕过", async () => {
  const tmp = MakeTempDir_();
  try {
    const abs_slash = tmp.dir.replace(/\\/g, "/");
    const rule_root = process.platform === "win32"
      ? `/${abs_slash[0].toLowerCase()}${abs_slash.slice(2)}`
      : `/${abs_slash}`;
    let asks = 0;
    const pm = new PermissionManager({
      mode: "dontAsk",
      roots: NormalizeRoots_(tmp.dir, []),
      ask: async () => { asks += 1; return { value: "allow" }; },
      allow_rules: [
        `Edit(${rule_root}/**)`,
        "Bash(git status:*)",
        "Bash(git add:*)",
        "Bash(git commit:*)",
        "Bash(npm test:*)",
      ],
      deny_rules: ["Bash(curl:*)", "Bash(git push:*)"],
    });
    const can = async (name, input) => (await pm.AuthorizeTool_(name, input, { cwd: tmp.dir })).allow;

    // 只读 / 工作区内
    assert.equal(await can("Read", { file_path: "a.txt" }), true);
    assert.equal(await can("Glob", { pattern: "**/*.ts" }), true);
    assert.equal(await can("Grep", { pattern: "x" }), true);
    assert.equal(await can("Bash", { command: "ls -la" }), true);
    assert.equal(await can("Bash", { command: "git status" }), true);
    // Edit 规则覆盖 Write 与 Edit（工作区内），工作区外拒绝
    assert.equal(await can("Write", { file_path: join(tmp.dir, "new.txt"), content: "x" }), true);
    assert.equal(await can("Edit", { file_path: "a.txt", old_string: "x", new_string: "y" }), true);
    assert.equal(await can("Write", { file_path: join(tmp.dir, "..", "outside.txt"), content: "x" }), false);
    assert.equal(await can("Edit", { file_path: join(tmp.dir, "..", "outside.txt"), old_string: "a", new_string: "b" }), false);
    assert.equal(await can("Read", { file_path: join(tmp.dir, "..", "outside.txt") }), false);
    // 允许规则的前缀命令与复合命令（含引号内 &&）
    assert.equal(await can("Bash", { command: "npm test -- --run" }), true);
    assert.equal(await can("Bash", { command: "git add a.txt && git commit -m 'fix && test'" }), true);
    assert.equal(await can("Bash", { command: "npm test && git status" }), true);
    // 复合命令中任一子命令未被允许/只读 → 拒绝（不得整段凭前缀放行）
    assert.equal(await can("Bash", { command: "npm test && curl http://evil.example" }), false);
    assert.equal(await can("Bash", { command: "npm test && node -e 'x'" }), false);
    assert.equal(await can("Bash", { command: "git commit -m x; rm -rf /" }), false);
    // 重定向 / 命令替换不能用前缀 allow 规则绕过
    assert.equal(await can("Bash", { command: "npm test > /tmp/out" }), false);
    assert.equal(await can("Bash", { command: "npm test $(whoami)" }), false);
    // deny 规则优先于 allow，且命中任一子命令即拒绝
    assert.equal(await can("Bash", { command: "curl http://x" }), false);
    assert.equal(await can("Bash", { command: "git status && git push" }), false);
    assert.equal(await can("Bash", { command: "git status && curl http://x" }), false);
    // dontAsk 永不弹权限确认，且不能被 Shift+Tab 切走
    assert.equal(asks, 0, "dontAsk 模式不应调用 ask 回调");
    assert.equal(pm.ToggleBypass_(), "dontAsk");
    assert.equal(pm.Mode_(), "dontAsk");
    // 直接规则匹配行为
    assert.equal(RuleMatches_(`Edit(${rule_root}/**)`, "Write", { file_path: join(tmp.dir, "x.txt") }, { cwd: tmp.dir }), true);
    assert.equal(RuleMatches_("Bash(git commit:*)", "Bash", { command: "git commit -m 'a && b'" }), true);
    assert.equal(RuleMatches_("Bash(curl:*)", "Bash", { command: "git status && curl x" }, { any_segment: true }), true);
    assert.equal(RuleMatches_("Bash(curl:*)", "Bash", { command: "git status && curl x" }), false);
  } finally { tmp.Cleanup(); }
});

test("文件工具：Write/Read/Edit/Glob/Grep 与权限联动", async () => {
  const tmp = MakeTempDir_();
  try {
    const pm = new PermissionManager({ mode: "bypassPermissions", roots: NormalizeRoots_(tmp.dir) });
    const opts = { cwd: tmp.dir, permission: pm };
    const w = await ExecuteTool_("Write", { file_path: "src/a.ts", content: "export const x = 1;\n// TODO fix\n" }, opts);
    assert.match(w, /已写入 src\/a\.ts/);
    assert.equal(readFileSync(join(tmp.dir, "src", "a.ts"), "utf8"), "export const x = 1;\n// TODO fix\n");

    const r = await ExecuteTool_("Read", { file_path: "src/a.ts", offset: 1, limit: 10 }, opts);
    assert.match(r, /1\texport const x = 1;/);
    assert.match(r, /2\t\/\/ TODO fix/);

    await assert.rejects(() => ExecuteTool_("Edit", { file_path: "src/a.ts", old_string: "missing", new_string: "y" }, opts), /未找到 old_string/);
    await assert.rejects(() => ExecuteTool_("Edit", { file_path: "src/a.ts", old_string: " ", new_string: "x" }, opts), /出现/);
    const e = await ExecuteTool_("Edit", { file_path: "src/a.ts", old_string: "// TODO fix", new_string: "// done" }, opts);
    assert.match(e, /已编辑/);
    assert.match(readFileSync(join(tmp.dir, "src", "a.ts"), "utf8"), /\/\/ done/);

    writeFileSync(join(tmp.dir, "src", "b.js"), "console.log('hi');\n", "utf8");
    const g = await ExecuteTool_("Glob", { pattern: "**/*.ts" }, opts);
    assert.equal(g, "src/a.ts");
    await assert.rejects(() => ExecuteTool_("Glob", { pattern: "*", path: "no-such-dir" }, opts), /路径不存在/);
    const gr = await ExecuteTool_("Grep", { pattern: "console\\.log", path: "src", output_mode: "content" }, opts);
    assert.match(gr, /src\/b\.js:1:console\.log/);
    const gr2 = await ExecuteTool_("Grep", { pattern: "console\\.log", path: "src", output_mode: "files_with_matches" }, opts);
    assert.equal(gr2, "src/b.js");
    const gr3 = await ExecuteTool_("Grep", { pattern: "console\\.log", path: "src", output_mode: "count" }, opts);
    assert.equal(gr3, "src/b.js:1");
    assert.equal(await ExecuteTool_("Grep", { pattern: "nothing-here-xyz", path: "src" }, opts), "No matches found");

    // 权限拒绝：默认模式下写操作需要确认，无 ask → 拒绝
    const pm_deny = new PermissionManager({ mode: "default", roots: NormalizeRoots_(tmp.dir), ask: null });
    await assert.rejects(
      () => ExecuteTool_("Write", { file_path: "deny.txt", content: "x" }, { cwd: tmp.dir, permission: pm_deny }),
      /需要用户确认权限/,
    );
  } finally { tmp.Cleanup(); }
});

test("Bash 工具：真实执行命令并返回输出/退出码", async () => {
  const tmp = MakeTempDir_();
  try {
    const pm = new PermissionManager({ mode: "bypassPermissions", roots: NormalizeRoots_(tmp.dir) });
    const out = await ExecuteTool_("Bash", { command: "echo hello-bash" }, { cwd: tmp.dir, permission: pm });
    assert.match(out, /hello-bash/);
    const failed = await ExecuteTool_("Bash", { command: "exit 3" }, { cwd: tmp.dir, permission: pm });
    assert.match(failed, /Exit code: 3/);
    await assert.rejects(
      () => ExecuteTool_("Bash", { command: "touch new-file.txt" }, { cwd: tmp.dir, permission: new PermissionManager({ mode: "plan", roots: NormalizeRoots_(tmp.dir) }) }),
      /plan 模式/,
    );
  } finally { tmp.Cleanup(); }
});
