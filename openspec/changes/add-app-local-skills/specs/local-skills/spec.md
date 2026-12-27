# Spec Delta

## Purpose

让 sessionDae 拥有独立于 Claude Code 与外部服务的本地技能（skill）目录：用户可把兼容 Claude 格式的 `SKILL.md` 技能文件夹复制到应用数据目录，内置桥接 CLI 会话按渐进式披露方式发现并按需加载使用。

## ADDED Requirements

### Requirement: 应用自有技能目录与发现
系统 SHALL 使用应用自有目录存放技能，默认 `<数据目录>/skills`（通常 `~/.sessionDae/skills`），并 SHALL 支持通过 `SESSIONDAE_SKILLS_DIR` 覆盖该目录；系统 MUST NOT 把 `~/.claude/skills`、`~/.claude/settings.json` 或远程服务作为技能来源。

#### Scenario: 使用默认技能目录
- **WHEN** 未设置 `SESSIONDAE_SKILLS_DIR` 且服务启动
- **THEN** 系统使用 `<数据目录>/skills`（如 `~/.sessionDae/skills`）作为唯一技能扫描目录

#### Scenario: 使用覆盖目录
- **WHEN** 设置 `SESSIONDAE_SKILLS_DIR` 指向一个存在的目录且服务启动
- **THEN** 系统只扫描该目录，忽略默认目录中的技能

#### Scenario: 不读取 Claude 技能目录
- **WHEN** `~/.claude/skills` 中存在技能但应用技能目录中不存在同名技能
- **THEN** 该技能不会出现在会话可用的技能清单中

### Requirement: SKILL.md 格式解析与兼容
系统 SHALL 兼容 Claude skill 的目录格式：每个一级子目录内的 `SKILL.md`（兼容 `skill.md`）为一个技能；系统 SHALL 解析可选 YAML frontmatter 的 `name` 与 `description`，缺失时分别以目录名和正文首个非空文本行兜底；无效目录或缺少技能文件时 SHALL 跳过且不报错。

#### Scenario: 解析带 frontmatter 的技能
- **WHEN** 技能目录包含带 `name` 与 `description` frontmatter 的 `SKILL.md`
- **THEN** 系统以 frontmatter 的 `name` 作为技能名、`description` 作为技能描述

#### Scenario: frontmatter 缺失时的兜底
- **WHEN** `SKILL.md` 没有 frontmatter 或缺少 `description`
- **THEN** 系统以目录名作为技能名，并以正文首个非空行（去掉标题符号）作为描述

#### Scenario: 跳过无效条目
- **WHEN** 技能目录中存在没有 `SKILL.md` 的子目录、隐藏目录或损坏文件
- **THEN** 系统忽略这些条目，其余有效技能仍正常加载

#### Scenario: 限制扫描规模
- **WHEN** 单个技能文件超过大小上限或技能总数超过数量上限
- **THEN** 系统跳过超限条目，不阻塞服务启动

### Requirement: 启动准备与子进程环境注入
系统 SHALL 在启动时准备技能目录（不存在时创建空目录）、只读扫描有效技能并在日志中输出技能数量与名称；服务端 SHALL 将会话扫描使用的技能目录路径通过 `SESSIONDAE_SKILLS_DIR` 注入内置 CLI 会话环境；系统 MUST NOT 修改用户已有技能文件内容。

#### Scenario: 启动日志显示技能
- **WHEN** 技能目录中存在有效技能且服务启动
- **THEN** 启动日志包含技能数量、技能目录路径，并列出有效技能名

#### Scenario: 空技能目录可正常启动
- **WHEN** 技能目录不存在或为空且服务启动
- **THEN** 服务正常启动并创建空的技能目录，不产生错误退出

#### Scenario: 技能目录注入会话
- **WHEN** 内置桥接 CLI 会话启动
- **THEN** 会话进程环境中的 `SESSIONDAE_SKILLS_DIR` 等于当前配置的技能目录

### Requirement: 渐进式技能提示
当技能目录中存在至少一个有效技能时，系统 SHALL 只在发送给模型的 system prompt 中加入可用技能清单（技能名与描述）和按需调用 `Skill` 工具的说明，MUST NOT 预先把所有技能正文注入上下文；当没有任何有效技能时，system prompt MUST 与未引入技能前保持一致。

#### Scenario: 有技能时的提示
- **WHEN** 会话启动时技能目录包含有效技能
- **THEN** system prompt 包含每个技能的名称与描述，并提示模型在任务匹配时先调用 `Skill` 工具加载完整说明

#### Scenario: 无技能时保持原样
- **WHEN** 技能目录为空或不存在有效技能
- **THEN** system prompt 不包含技能清单，工具定义与原有行为一致

### Requirement: Skill 工具按需加载
当存在有效技能时，系统 SHALL 向模型提供名为 `Skill` 的工具，入参为必填的技能名 `skill` 与可选参数 `args`；调用成功时 SHALL 返回该技能的完整 `SKILL.md` 正文（含技能描述）以及该技能所在目录的绝对路径，供模型继续用现有工具读取附带文件或脚本；技能正文中的 `$ARGUMENTS` 占位符 SHALL 在提供 `args` 时被替换为参数文本。

#### Scenario: 成功加载技能
- **WHEN** 模型以存在的技能名调用 `Skill`
- **THEN** 工具返回包含技能正文与“Base directory for this skill: <技能目录>”的结果，并作为 tool_result 继续会话

#### Scenario: 解析技能附带文件
- **WHEN** 技能正文引用了相对路径的参考文件或脚本
- **THEN** 模型可根据返回的技能目录绝对路径，用现有 Read/Glob/Grep/Bash 工具访问这些文件

#### Scenario: 传入技能参数
- **WHEN** 模型调用 `Skill` 时传入 `args` 且技能正文包含 `$ARGUMENTS`
- **THEN** 返回正文中的 `$ARGUMENTS` 被 `args` 文本替换

#### Scenario: 技能不存在
- **WHEN** 模型以不存在的技能名调用 `Skill`
- **THEN** 工具返回可读错误信息并列出当前可用技能名，会话继续运行而不崩溃

### Requirement: 只读会话与无技能兼容
只读的 btw 会话 SHALL 允许调用 `Skill` 工具（只读加载技能说明），原有对 Write/Edit/非只读 Bash 的限制 MUST 保持不变；没有任何有效技能时，系统 MUST NOT 向模型暴露 `Skill` 工具。

#### Scenario: btw 只读会话使用技能
- **WHEN** btw 只读会话的模型调用 `Skill`
- **THEN** 技能加载成功，同时写文件与非只读命令仍被拒绝

#### Scenario: 无技能时不暴露 Skill 工具
- **WHEN** 技能目录为空
- **THEN** 发给模型的工具定义只包含原有 Bash、Read、Write、Edit、Glob、Grep
