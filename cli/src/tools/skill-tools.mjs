// sessionDae/cli/src/tools/skill-tools.mjs
//
// Skill 工具：按需加载应用自有技能（~/.sessionDae/skills）的完整 SKILL.md。
// 行为对齐 Claude Code SkillTool 的核心语义：
//   - 入参 { skill, args? }；
//   - 返回 "Base directory for this skill: <dir>" + 技能描述 + 正文；
//   - 支持 $ARGUMENTS / $ARGUMENTS[n] / $n / 命名参数 与 ${CLAUDE_SKILL_DIR} / ${CLAUDE_SESSION_ID}。

import { FindSkill_, BuildSkillInvocation_ } from "../../../server/services/skills.mjs";

export const SKILL_TOOL_DEFINITION = {
  name: "Skill",
  description:
    "Execute a skill within the main conversation. When users ask you to perform tasks, check if any available skill matches; skills provide specialized capabilities and domain knowledge. " +
    "When users reference a slash command or skill name (e.g. \"/commit\"), or the task matches a skill description listed in the system prompt, invoke this tool with the skill name and optional arguments BEFORE generating any other response about the task. " +
    "Never mention a skill without actually calling this tool. Do not invoke a skill that is already loaded in the current turn.",
  input_schema: {
    type: "object",
    properties: {
      skill: { type: "string", description: "The skill name from the available skills list (exact name, e.g. \"review\" or \"plugin:skill\")" },
      args: { type: "string", description: "Optional arguments passed to the skill (replaces $ARGUMENTS in the skill content)" },
    },
    required: ["skill"],
  },
};

export async function ExecuteSkillTool_(input, opts = {}) {
  const name = String(input?.skill ?? input?.name ?? "").trim();
  if (!name) throw new Error("skill 不能为空（请传入可用技能清单中的技能名称）");
  if (name.startsWith("/")) {
    // 用户/模型偶尔会带斜杠；去掉后按技能名查找
    return ExecuteSkillTool_({ ...input, skill: name.slice(1) }, opts);
  }
  const skills = Array.isArray(opts.skills) ? opts.skills : [];
  const skill = FindSkill_(skills, name);
  if (!skill) {
    const names = skills.map((s) => s.name).join("、") || "（当前没有可用技能）";
    throw new Error(`未找到技能「${name}」。可用技能：${names}`);
  }
  if (skill.disable_model_invocation) {
    throw new Error(`技能「${skill.name}」禁止由模型主动调用（disable-model-invocation），请由用户通过 /skill ${skill.name} 触发。`);
  }
  return BuildSkillInvocation_(skill, {
    args: typeof input?.args === "string" ? input.args : undefined,
    session_id: opts.session_id || "",
  });
}
