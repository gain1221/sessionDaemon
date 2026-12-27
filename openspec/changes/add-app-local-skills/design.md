# Design

## Context

- 主会话当前由内置桥接 CLI（`tools/mock-cli`）驱动：`tools/mock-cli/index.mjs` 的实时模式直接调用模型网关的 Messages API，`FetchLiveRound_` 发送 `system` 与 `tools`，`RunOneTool_` 通过 `tools/mock-cli/agent-tools.mjs` 的 `ExecuteTool_` 执行本地工具并把结果作为 `tool_result` 回传。
- 服务端构建会话子进程环境：`BuildProviderEnv` 返回的环境覆盖项会合并进 `BuildChildEnv_`；`pty-manager.mjs` 每次 spawn 会话时调用。技能目录路径可以在这里注入，避免修改大量 spawn 调用点。
- 技能目录属于应用数据目录（`ctx.config.data_dir`，默认 `~/.sessionDae`）；现有的 `config.mjs` 负责把路径解析结果集中到 `config` 对象。
- 本机当前没有真实外部 Claude Code CLI 参与主会话；旧版外部 CLI / 远程技能服务依赖已被清理，不应重新引入。

## Goals / Non-Goals

**Goals:**
- 提供应用自有技能目录（默认 `<data_dir>/skills`，支持 `SESSIONDAE_SKILLS_DIR` 覆盖），兼容 Claude skill 的 `SKILL.md` 文件夹格式。
- 内置桥接 CLI 以渐进式披露方式使用技能：system prompt 只放名称与描述，模型通过 `Skill` 工具按需加载正文。
- 无缝兼容：技能目录为空或不存在时，system prompt 与工具定义保持原样。
- 纯本地、只读扫描用户技能文件，不依赖外部 CLI、远程服务或 Claude 配置目录。

**Non-Goals:**
- 不做设置页的技能管理 UI（列表、导入、删除、启停）。
- 不做 `.zip` 安装、版本更新、远程目录或跨机器同步。
- 不做 `context: fork` 子代理执行、`allowed-tools` 权限收紧、`/skill-name` 斜杠命令注册。
- 不支持真实 Claude Code CLI 的 `--add-dir` 技能发现（当前主线只用自带内置 CLI）。
- 不做技能热重载（进程内每次会话启动时扫描；新增技能后新建会话或重启生效）。

## Decisions

### 1. 共享技能模块放在 `server/services/skills.mjs`

- 统一实现路径解析、`SKILL.md` 解析、目录扫描、按名查找与提示词生成，只依赖 Node 内置模块。
- `tools/mock-cli/agent-tools.mjs` 通过相对路径 `../../server/services/skills.mjs` 导入，避免服务端与桥接 CLI 各写一套解析器导致行为漂移。
- 备选：把扫描逻辑直接写进 `tools/mock-cli`。否决原因：服务端启动日志/配置也需要同一套解析，重复实现容易不一致；该模块无外部依赖，导入成本低。

### 2. 目录与路径解析

- `config.mjs` 增加 `skills_dir`：`SESSIONDAE_SKILLS_DIR` 优先，否则 `resolve(roots.data_dir, "skills")`。
- 技能格式：`<skills_dir>/<name>/SKILL.md`（同时接受 `skill.md`）；只扫描一级非隐藏子目录，避免误把任意 Markdown 当技能。
- 解析 frontmatter：支持简单 `key: value`、引号字符串、`|` / `>` 多行块；`name` / `description` 缺失时分别用目录名、正文首个非空行兜底。
- 限额：单文件最大 256KB、最多 200 个技能；跳过损坏/超限/无技能文件的条目，不抛异常。

### 3. 启动准备与日志

- `index.mjs` 启动早期调用 `PrepareSkillsDir_(config)`：创建空技能目录（`mkdirSync recursive`，失败忽略）、只读扫描，并输出 `[server] Skills: N skill(s) from <dir> (name1, name2)`。
- 只创建应用数据目录下的技能目录，不创建/不触碰 `~/.claude/skills`。

### 4. 会话环境注入

- `BuildProviderEnv(ctx, provider)` 开头设置 `env.SESSIONDAE_SKILLS_DIR = ctx.config.skills_dir`（存在时）。该环境随 `provider_env` 合并到 PTY 与无头子进程环境，内置桥接 CLI 可直接读取。
- 即使技能目录为空也注入路径，使 CLI 扫描逻辑统一（扫描结果为空 → 不改变提示和工具）。

### 5. mock-cli 技能加载与工具暴露

- `ResolveSkillsDir_(env)`：`SESSIONDAE_SKILLS_DIR` 优先，否则 `~/.sessionDae/skills`（兜底供不经服务端单独运行 mock-cli 时使用）。
- 实时模式启动时扫描一次技能列表：
  - 有技能：`BuildSystemPrompt_` 追加 `## 可用技能（Skills）` 段（只含 `name: description` 与调用 `Skill` 的说明）；工具定义在原有 6 个工具后追加 `Skill`。
  - 无技能：不追加提示、不追加工具，返回值与改造前完全一致。
- `Skill` 工具 schema：`{ skill: string (required), args?: string }`，与 Claude 的工具入参命名保持一致。
- 执行 `Skill`：
  - 按名称精确匹配，找不到时再大小写不敏感匹配；仍找不到则抛出包含当前可用技能名的可读错误，由现有工具错误处理转成 `is_error` 的 `tool_result`。
  - 返回文本格式：`Base directory for this skill: <技能目录绝对路径>` + 描述 + 正文；若提供 `args`，将正文中的 `$ARGUMENTS` 替换为 `args` 文本。
  - 带技能目录绝对路径是为了让模型用现有 `Read` / `Glob` / `Grep` / `Bash` 正确读取技能引用的附带文件。
  - `Skill` 为纯读取操作：btw 只读会话的 `ExecuteTool_` 限制只拦截 `Write`/`Edit`/非只读 `Bash`，`Skill` 自然放行。
- 截断策略：`RunOneTool_` 当前把所有工具结果截断到 `TOOL_RESULT_MAX_CHARS = 30_000`；`Skill` 结果需要完整正文，因此对 `Skill` 结果不应用该截断（技能文件本身已限制在 256KB 内）。

### 6. 技能正文与附带文件

- `Skill` 工具只返回 `SKILL.md` 文本，不自动执行脚本、不复制文件；技能正文中引用的 `references/*.md`、`scripts/*` 由模型根据返回的 base directory 用现有本地工具访问。
- 扫描与加载均是只读操作；应用不会修改技能文件。

## Risks / Trade-offs

- [模型不主动调用 Skill] → 在 system prompt 中明确要求“任务匹配技能描述时先调用 Skill 工具”；技能清单只包含精准的 `description`，与 Claude 的触发方式一致。
- [大技能撑爆上下文] → 单文件限制 256KB、最多 200 个；只在模型调用时加载单个技能正文，不预载全部正文。
- [Windows 路径与中文内容] → 技能目录/正文使用 UTF-8 读取；返回绝对路径，Bash/Read 工具已支持 Windows 路径与 Git Bash 路径转换。
- [mock-cli 与服务端共享模块的部署耦合] → `skills.mjs` 仅依赖 Node 内置模块，且 mock-cli 本就位于同一仓库；单测直接覆盖两者互操作。
- [技能更新后旧会话仍用旧清单] → 文档说明新增/修改技能后需要新建会话（或重启应用）；后续如需要可在每轮请求前重扫。

## Migration Plan

- 纯增量功能，无数据迁移：启动时创建空 `<data_dir>/skills` 目录。
- 回滚简单：删除 `skills_dir` 注入与 mock-cli 的 Skill 工具/提示逻辑即可恢复到原行为，技能目录可保留。
- 使用方式：将 `~/.claude/skills/<skill>/` 直接复制到 `~/.sessionDae/skills/<skill>/`，重启应用或新建会话后生效。
