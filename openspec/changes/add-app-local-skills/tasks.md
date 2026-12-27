# Tasks

## 1. 技能核心服务与配置

- [x] 1.1 新增 `server/services/skills.mjs`：实现路径解析（`SESSIONDAE_SKILLS_DIR` > `<data_dir>/skills`）、`SKILL.md` frontmatter 解析、目录只读扫描（跳过隐藏/无效/超限条目）、按名查找、技能提示词生成与启动目录准备；通过 `node --test server/__tests__/skills.test.mjs` 覆盖解析、兜底、跳过与上限场景
- [x] 1.2 在 `server/config.mjs` 增加 `skills_dir` 配置（默认 `<data_dir>/skills`，`SESSIONDAE_SKILLS_DIR` 覆盖）；在 `server/__tests__/config-local-mode.test.mjs` 增加默认路径与覆盖路径断言并确认通过
- [x] 1.3 编写 `server/__tests__/skills.test.mjs` 单测，覆盖带/不带 frontmatter、描述兜底、无效条目跳过、数量/大小上限、`FindSkill_` 大小写回退与技能清单提示；确认 `node --test server/__tests__/skills.test.mjs` 全部通过

## 2. 服务端启动与会话环境集成

- [x] 2.1 在 `server/services/provider.mjs` 的 `BuildProviderEnv` 注入 `SESSIONDAE_SKILLS_DIR`；在 `server/__tests__/provider-local-mode.test.mjs` 增加断言并确认 `node --test server/__tests__/provider-local-mode.test.mjs` 通过
- [x] 2.2 在 `server/index.mjs` 启动阶段调用技能目录准备函数并输出 `[server] Skills: N skill(s) from <dir> (...)` 日志；启动临时服务（或集成冒烟）验证日志包含技能数量与目录、空目录时正常启动
- [x] 2.3 确认服务端不读取/不写入 `~/.claude/skills` 与 `~/.claude/settings.json`：为技能目录相关单测使用临时目录断言无外部路径访问，`node --test server/__tests__/skills.test.mjs server/__tests__/local-mode-integration.test.mjs` 通过

## 3. mock-cli 技能提示与 Skill 工具

- [x] 3.1 在 `tools/mock-cli/agent-tools.mjs` 增加技能支持：`ResolveSkillsDir_`、`BuildToolDefinitions_`（有技能时追加 `Skill` 工具，无技能时返回原 `TOOL_DEFINITIONS`）、`BuildSystemPrompt_` 技能清单段（无技能时输出不变）、`ExecuteTool_` 的 `Skill` 分支（返回目录路径+描述+正文、`$ARGUMENTS` 替换、未知技能报错、只读模式放行）
- [x] 3.2 在 `tools/mock-cli/agent-tools.test.mjs` 增加测试：有/无技能时工具定义与 system prompt 的差异、`Skill` 成功加载与附带文件目录、参数替换、未知技能错误、btw 只读模式允许 `Skill` 且仍拒绝写操作；确认 `node --test tools/mock-cli/agent-tools.test.mjs` 通过
- [x] 3.3 在 `tools/mock-cli/index.mjs` 接入技能：按 `SESSIONDAE_SKILLS_DIR` 扫描并构建 system prompt 与工具定义、向 `ExecuteTool_` 传入技能列表/目录、`Skill` 结果不按 30k 通用上限截断（遵循 256KB 技能文件上限）；通过实时模式网关桩测试或单测验证请求 body 中 system/tools 含技能信息且无技能时与现状一致

## 4. 文档与回归验证

- [x] 4.1 更新 `docs/environment.md`、`docs/setup.md`、`README.md`、`server/.env.example`，说明 `SESSIONDAE_SKILLS_DIR`、`~/.sessionDae/skills/<name>/SKILL.md` 目录结构与复制 Claude skill 的用法；核对文档中的默认路径、环境变量与实现一致
- [x] 4.2 运行 `node scripts/test.mjs` 确认后端/桥接 CLI 测试、`tsc --noEmit`、vitest 全部通过；运行 `openspec validate add-app-local-skills --strict` 确认方案校验通过
- [x] 4.3 用临时 `SESSIONDAE_SKILLS_DIR`（放入一个测试 `SKILL.md`）完成一次端到端冒烟：启动服务/内置 CLI 或实时模式网关桩，确认模型请求包含技能清单与 `Skill` 工具、调用 `Skill` 得到正文与目录路径

## Workflow follow-up

- 完成实现与验证后，经用户确认再归档 `add-app-local-skills` 变更。
- 归档后按需新建会话/重启桌面应用使新技能目录在运行实例中生效。
