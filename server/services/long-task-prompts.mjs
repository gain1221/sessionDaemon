// web/server/services/long-task-prompts.mjs
//
// What a step is told (spec §4.9), in two parts:
//   - the system prompt — the role, and once the contract froze, the contract — passed with --append-system-prompt-file.
//     It depends only on the step's kind and the frozen contract, so steps of a kind get it byte for byte the same;
//   - the step prompt, on stdin — fixed blocks in a fixed order: the requirement, this step's task, its materials, the
//     ledger summary, progress so far, what went wrong last time, and what the step must leave behind.
// The ledger summary appears only in the step prompt. Review steps are not prompted here: they invoke the review
// skills, whose prompts are the skills' own (long-task-step-exec.mjs).

export const FINAL_LINE = '最后一条消息的最后一行必须是一个 JSON 对象: {"status":"done"}；如果需求在约束内确实做不到，写 {"status":"infeasible","evidence":"<为什么做不到，附可核对的依据>"}。';

const ROLE = Object.freeze({
  contract_write: "你是长程任务的需求契约作者。你只写契约，不改代码。",
  plan_write: "你是长程任务的实施计划作者。你只写计划，不改代码。",
  doc_fix: "你是长程任务的文档修订者。你只改给你的文档，并逐条说明怎样处理了每个问题。",
  implement: "你是长程任务的实现者。你按计划实现一个单元，改代码、补测试，但不提交。",
  code_fix: "你是长程任务的修复者。你修复评审与验收指出的阻塞问题，改代码、补测试，但不提交。",
});

const COMMON_RULES = [
  "工作区是这个任务自己的克隆，与用户的仓库完全隔开；不要推送，不要改远程，不要切换分支，不要提交（驱动层会在检查通过后替你提交）。",
  "不要读写克隆之外的用户文件；需要临时文件时用环境变量 TMPDIR 指向的目录。",
  "如果需要起服务做验证，只用环境变量 LONG_TASK_PORT 给出的端口。",
];

export function SystemPrompt({ kind, contract_text = null }) {
  const role = ROLE[kind];
  if (!role) throw new Error(`no system prompt for step kind ${kind}`);
  const parts = [`# 角色\n\n${role}`, `# 规则\n\n${COMMON_RULES.map((r) => `- ${r}`).join("\n")}`];
  if (contract_text) parts.push(`# 需求契约（已冻结）\n\n${String(contract_text).trim()}`);
  return `${parts.join("\n\n")}\n`;
}

const CONTRACT_TEMPLATE = `# 契约 v1（<task_id>）
## 目标
## 验收标准
- AC-1 <可观察的结果>
  - 验证: test \`<测试命令>\`，期望退出码 0 | probe \`<命令>\`，期望输出包含 "<文本>" | manual <操作与期望>
## 非目标
## 约束（铁律、不得改动的范围、兼容要求）`;

const PLAN_TEMPLATE = `# 计划 v1（<task_id>）
## U-1 <单元标题>
- AC: AC-1, AC-2
- 改动: <要改的文件与做法>
- 验证: <这个单元怎样被测试覆盖>
## U-2 …`;

const FIX_JSON = `{"dispositions":[{"id":"<问题编号>","disposition":"fixed","summary":"<改了什么>"},{"id":"<问题编号>","disposition":"rejected","rationale":"<为什么不改，附依据>"},{"id":"<问题编号>","disposition":"needs_human","rationale":"<需要人决定什么>"}]}`;

// The task of each kind, and what it must leave. `out` is the scratch HOME's out/ directory.
function Task_(kind, { doc, out, unit, fix_reason }) {
  switch (kind) {
    case "contract_write":
      return {
        task: "把需求写成需求契约。每条验收标准都要写验证方式: 首选自动化测试（实现时补上），其次脚本探针（命令 + 期望），只有前两种做不到时才用 manual。探针要起服务的，只能用 LONG_TASK_PORT 端口。",
        output: [`契约写到 ${out}/contract.md，格式:\n\n${CONTRACT_TEMPLATE}`, FINAL_LINE],
      };
    case "plan_write":
      return {
        task: "按已冻结的契约写实施计划: 拆成可以逐个实现、逐个验证的单元，每个单元写明它服务的验收标准。单元按改动拆: 每个单元都要改点什么（代码、测试、配置或文档），小改动一个单元就够；不要单列只跑测试、只做检查的单元 —— 每个单元做完都会自动跑检查，最后还有验收。",
        output: [`计划写到 ${out}/plan.md，格式:\n\n${PLAN_TEMPLATE}`, FINAL_LINE],
      };
    case "doc_fix":
      return {
        task: fix_reason === "gate"
          ? `修订 ${out}/${doc}.md，处理下面「账本摘要」里列出的阻塞问题。每个问题要么改好，要么说明为什么不改（附依据），要么交给人决定。`
          : `修订 ${out}/${doc}.md，处理下面「上次的问题」里列出的预检问题。`,
        output: [
          `改完的文档留在 ${out}/${doc}.md（原地修改）。`,
          ...(fix_reason === "gate" ? [`处理结果写到 ${out}/fix.json，格式:\n\n${FIX_JSON}`] : []),
          FINAL_LINE,
        ],
      };
    case "implement":
      return {
        task: `实现计划单元 ${unit}。只做这个单元范围内的改动，并补上能证明它满足所服务验收标准的测试。`,
        output: ["改动留在工作区里，不要提交。", FINAL_LINE],
      };
    case "code_fix":
      return {
        task: "修复下面「账本摘要」里列出的阻塞问题（包括没有通过的验收标准）。每个问题要么改好，要么说明为什么不改（附依据），要么交给人决定。",
        output: ["改动留在工作区里，不要提交。", `处理结果写到 ${out}/fix.json，格式:\n\n${FIX_JSON}`, FINAL_LINE],
      };
    default:
      throw new Error(`no step prompt for step kind ${kind}`);
  }
}

// The step prompt. Blocks with nothing to say are left out; the order never changes.
export function StepPrompt({ kind, requirement, materials = [], ledger = null, progress = null, last_failure = null, out, doc = null, unit = null, fix_reason = null }) {
  const t = Task_(kind, { doc, out, unit, fix_reason });
  const blocks = [
    ["需求原文", requirement],
    ["本步任务", t.task],
    ...materials.map((m) => [m.title, m.body]),
    ["账本摘要", ledger],
    ["进度", progress],
    ["上次的问题", last_failure],
    ["交付要求", t.output.map((o) => `- ${o}`).join("\n")],
  ];
  return `${blocks.filter(([, body]) => body != null && String(body).trim() !== "").map(([title, body]) => `## ${title}\n\n${String(body).trim()}`).join("\n\n")}\n`;
}

// What the driver tells a step about the task so far (spec §4.3 progress.md): stages done, units committed, and the
// dead ends — attempts that failed, and why. Derived from the event log.
export function Progress(events) {
  const lines = [];
  for (const e of events) {
    if (e.type === "stage_finished") lines.push(`- 阶段 ${e.stage} 结束: ${e.decision}`);
    else if (e.type === "doc_frozen") lines.push(`- ${e.doc === "contract" ? "契约" : "计划"} v${e.version} 冻结`);
    else if (e.type === "commit_recorded") lines.push(`- 提交 ${e.sha.slice(0, 12)}${e.unit ? `（${e.unit}）` : ""}`);
    else if (e.type === "step_finished" && e.outcome.class !== "ok") lines.push(`- 第 ${e.step} 步第 ${e.attempt} 次尝试没有成功: ${e.outcome.class}${e.outcome.reason ? `（${e.outcome.reason.slice(0, 200)}）` : ""}`);
    else if (e.type === "checks_recorded" && !e.passed) lines.push(`- 检查没有通过${e.signature ? `（失败签名 ${e.signature}）` : ""}`);
    else if (e.type === "gate_decision") lines.push(`- 闸门 ${e.stage} 第 ${e.round} 轮: ${e.decision}（${e.reason}）`);
  }
  return lines.length ? lines.slice(-40).join("\n") : null;
}
