# Proposal

## Why

sessionDae 当前主会话使用内置桥接 CLI（`tools/mock-cli`），它只实现了交互协议与本地工具，没有技能（skill）发现与加载能力；旧版实现依赖外部 CLI 与远程服务，已被清理，也与“只用自己项目、不依赖外部 CLI 与远程服务”的方向不符。

需要让 sessionDae 拥有自己的本地技能目录：用户可以把已有 Claude skill 的文件夹直接复制到 `~/.sessionDae/skills`，内置桥接 CLI 会话即可发现并按需加载使用，不读写 `~/.claude/skills` 或其他 Claude 配置。

## What Changes

- 新增应用自有技能目录：默认 `<数据目录>/skills`（通常 `~/.sessionDae/skills`，可用 `SESSIONDAE_SKILLS_DIR` 覆盖），兼容 Claude skill 的文件夹格式（`<skill-name>/SKILL.md`，支持 YAML frontmatter 的 `name` / `description`）
- 服务端启动时准备并扫描技能目录，把技能目录路径注入会话子进程环境；启动日志输出技能数量与名称
- 内置桥接 CLI（`tools/mock-cli`）在实时模式的 system prompt 中加入可用技能清单（只含技能名与描述），实现渐进式披露
- 内置桥接 CLI 新增 `Skill` 工具（入参 `{ skill, args? }`）：模型在任务匹配技能描述时调用，按需返回完整 `SKILL.md` 正文与技能目录路径；只读的 btw 会话也允许调用
- 没有任何可用技能时，system prompt、工具定义与会话行为保持与现状完全一致
- 不新增远程技能服务 / 外部 CLI 依赖，不改写 Claude 或 Codex 配置文件
- 本变更不包含设置页技能管理 UI（列表/导入/删除），该部分留待后续变更

## Capabilities

### New Capabilities

- `local-skills`: 应用自有技能目录的发现、解析、渐进式提示与内置桥接 CLI 的按需 `Skill` 加载行为

### Modified Capabilities

（无）

## Impact

- 新增 `server/services/skills.mjs`
- 修改 `server/config.mjs`（`skills_dir`）、`server/index.mjs`（启动准备与日志）、`server/services/provider.mjs`（注入 `SESSIONDAE_SKILLS_DIR`）
- 修改 `tools/mock-cli/agent-tools.mjs`、`tools/mock-cli/index.mjs`（技能清单提示与 `Skill` 工具）
- 新增/更新单测：技能解析与扫描、mock-cli `Skill` 工具与无技能兼容
- 文档补充 `SESSIONDAE_SKILLS_DIR` 与技能目录使用方式
