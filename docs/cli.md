# 项目自有 CLI（sessionDae CLI）

`cli/` 是 sessionDae 项目自带的本地 CLI，不依赖 Claude Code CLI，也不是 `tools/mock-cli` 的开发替身：

- 服务端默认把主会话（PTY 交互模式）和无头调用（`-p` 单次模式）都交给它；
- 可直接在终端独立运行，也可以通过 `cli/sessiondae`（POSIX）或 `cli/sessiondae.cmd`（Windows）启动；
- 与 Claude Code 保持参数面/技能格式/无头协议兼容，配置与数据目录只使用应用自有路径（`~/.sessionDae/` 与 `~/.sessiondae/.sedae-config.yaml`），**不读写** `~/.claude/settings.json`。

```bash
node cli/index.mjs --version      # 2.1.300 (sessionDae CLI 1.0.0)
node cli/index.mjs --help
node cli/index.mjs                # 交互式会话（由服务端在 PTY 中拉起，或终端直接使用）
node cli/index.mjs -p "解释这个项目" --output-format text
node cli/index.mjs -p "给出结构化结果" --output-format json \
  --json-schema '{"type":"object","properties":{"ok":{"type":"boolean"}},"required":["ok"]}'
```

服务端 CLI 解析顺序（`server/config.mjs`）：

1. `SESSIONDAE_CLI_PATH` 显式指定；
2. `SESSIONDAE_USE_MOCK_CLI=1` 时优先 `tools/mock-cli`（开发/离线测试用）；
3. 项目自有 CLI：`cli/sessiondae.cmd`（Windows）/ `cli/sessiondae`（POSIX）；
4. 旧版 `sessionDae/cli`（如存在）；
5. 回退 `tools/mock-cli`。

## 1. 配置与数据目录

| 内容 | 默认位置 | 覆盖方式 |
|---|---|---|
| 自有模型网关配置 | `~/.sessiondae/.sedae-config.yaml`（YAML，含 `base_url` / `api_key` / 可选 `model`、`models`；兼容 JSON 内容） | `SESSIONDAE_CONFIG`（指定路径）；`SESSIONDAE_WEB_DATA_DIR` 下则为 `<data_dir>/.sedae-config.yaml`；服务端会话还会经环境变量注入 `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_MODEL` |
| CLI 会话记录 | `<data_dir>/cli/sessions/<session-id>.jsonl` | `SESSIONDAE_CLI_SESSIONS_DIR` |
| 数据目录 | `~/.sessionDae` | `SESSIONDAE_WEB_DATA_DIR` |
| 本地技能 | `<data_dir>/skills/<name>/SKILL.md` | `SESSIONDAE_SKILLS_DIR` |
| 设置页模型选择 | `<data_dir>/model-settings.json` | `SESSIONDAE_MODEL_SETTINGS` |
| 价目表 | `cli/pricing.json` | `SESSIONDAE_PRICING`，其次 `MOCK_CLI_PRICING`（JSON） |

- 模型解析优先级：`--model` > `ANTHROPIC_MODEL` > 自有 `.sedae-config.yaml` 的 `model` > `model-settings.json` 的 `claude.main_model` > 配置/设置中的模型列表首项；
- effort 默认取 `model-settings.json` 中该模型的配置（`claude.efforts`），否则 `high`；
- API 模型 id 会去掉 `[1M]` / `[200k]` 之类的上下文档位后缀；
- 会话文件保存 `meta`、`message`、`meta_update`（模型、effort、thinking、权限模式与累计 usage）；`--resume <id>` / `--continue` 恢复历史，`--no-session-persistence` 不落盘。

## 2. 交互模式（服务端 PTY / 终端）

采用 Claude Code 的布局风格：**欢迎头部为浅黄色像素皮卡丘主题，正常对话区域沿用之前的浅灰色/深色风格**（零依赖 ANSI 重绘，不用全屏 alternate screen）：

- 欢迎头部：参考 `image.png` 的 21x20 像素格皮卡丘（身体黄 `#F7D631`、阴影 `#C3A329`、红脸颊 `#F76650`、深色轮廓 `#313131`，按半块字符 `▀▄` 渲染为 10 行终端行），右侧是浅黄色标题 `sessionDae CLI v1.0.0`、模型/effort 与工作目录（仅这里使用浅黄色）；
- 输入区：上下浅灰色横线包围的 `❯` 提示符（支持多行折行与光标定位），运行中显示 Claude Code 式淡黄色渐变状态文本 `思考中…` / `正在执行 <Tool>…`（`shimmer` 高光带每 50ms 扫过、按距离在柔和浅黄 `#EAD286` 与高光浅黄 `#FFF6C4` 间插值；无 Claude 的前置旋转符号/图标；超过 3 秒附暗色 ` · Ns`；`NO_COLOR` 时退化为纯文本）与 `esc to interrupt` 提示；
- 输出：用户消息 `❯` + 灰色背景块，助手文本 `●` 开头，工具调用 `● Tool(args)`（工具名加粗），工具结果 `  ⎿  …`（暗灰），错误/重试/压缩通知同样按 Claude Code 布局排版；
- 权限对话框：蓝紫色圆角边框盒，显示操作说明、`Do you want to proceed?` 与 `❯ 1. 允许一次 / 2. 本会话始终允许 / 3. 拒绝` 选项，Esc/数字键/↑↓/Enter 操作；
- 底部 footer 显示权限模式（`⏵⏵ bypass permissions on …` / `⏸ plan mode on …`，按模式着色）与 `? for shortcuts` / `esc to interrupt`；
- 增量（diff）渲染：打字只重写输入行、状态行只在内容变化时更新，不整屏擦除重绘，避免闪烁；
- 使用 OSC 协议与服务端气泡界面通信：OSC 9997 结构化事件（base64 JSON）、OSC 9998 状态/run 标识、OSC 9999 上下文与费用；
- 权限确认同时通过 `tui_dialog` 事件弹出网页对话框；
- Shift+Tab 在允许时切换 bypassPermissions ↔ acceptEdits，否则 default ↔ acceptEdits；状态栏文本与服务端 `DetectBypass_` 对齐；
- 运行中仍可接收服务端发来的 `/effort <level>`（发 `param_change` 事件）与 `/compact` 指令，也支持 Esc 中断；运行中用户提交的其他整行输入（包括服务端注入的 `<teammate-message>`）进入待处理队列，当前回合正常结束、被中断或出错恢复后按 FIFO 自动处理（`/` 开头走斜杠命令，其余作为新一轮用户消息）；权限对话框打开期间到达的 `<teammate-message>` 文本整段缓冲，不把其中数字当作选项快捷键、也不因附带回车确认或取消对话框，待对话框处理与回合结束后再入队处理；
- 输入支持光标移动、历史、Home/End/Delete、Ctrl+U/K/W/L、Ctrl+C 中断、Ctrl+D 退出、括号粘贴（跨 chunk 解析）。
- 斜杠命令补全（对齐 Claude Code）：输入 `/` 开头的命令名时，在输入框下方显示候选列表（最多 6 条滚动窗口、`❯` 指针 + 浅黄高亮选中项、参数提示与说明、`Tab 补全 · ↑/↓ 选择 · Enter 运行 · Esc 关闭` 提示行）；光标在行尾且首项以当前输入为前缀时，在输入后显示暗色 ghost 补全后缀（如 `/eff` 显示 `ort`）。
  - 候选按「精确名 > 前缀名 > 包含名 > 子序列 > 描述包含」排序（前缀层内短名优先，如 `/c` → `/cost`、`/clear`、`/compact`；`/eff` → `/effort`、`/com` → `/compact`）；仅输入 `/` 时 `/help` 置顶、其余按字母序。
  - 键位：`Tab` 把选中候选补全为 `/name `（带尾随空格，不执行）；`Enter` 在候选可见时运行选中命令；`↑/↓` 在候选间循环选择（无候选时仍为历史记录）；`Esc` 先关闭候选并保留输入（同一输入不再自动弹出，输入变化后恢复；再按一次才清空输入）。
  - 限制：不做 `@` 文件路径补全、参数值补全（如 `/effort <Tab>`）与行中（mid-input）斜杠命令补全；运行中指令缓冲与权限对话框不接入补全。
- 系统输出块与分隔：斜杠命令结果（`/effort`、`/help`、未知命令等）作为独立系统输出块渲染，不与模型回答文字混在一起——与模型回答/用户消息块之间空一行分隔，首行以暗色 `⎿` 分支符引导且内容使用系统灰样式，多行输出后续行缩进 5 列对齐（仅首行带分支符）；连续系统块之间不重复插入空行，启动后首个系统块无前导空行；系统块之后开始的模型回答（`●`）或用户消息块（上下横线框）前也补一个空行。

交互斜杠命令：

```text
/help /clear /model [id] /effort [level] /thinking <on|off> /permissions [mode]
/skills /skill <name> [args] /compact /cost /status /exit
```

## 3. 单次 / 无头模式（`-p` / `--print`）

提示词可作为位置参数，也可通过 stdin 传入（无位置提示词且 stdin 非 TTY 时读取 stdin；服务端长任务与智能伙伴都走 stdin）。输出格式：

| `--output-format` | 输出 |
|---|---|
| `text`（默认） | 最终回答文本；若 `--json-schema` 且没有文本则输出结构化结果 JSON |
| `json` | 单行 result JSON（含 `result`、`session_id`、`num_turns`、`usage`、`total_cost_usd`、`structured_output` 等） |
| `stream-json` | NDJSON 事件流：`system/init`、`assistant`、`user`（tool_result）、`result`；`--include-partial-messages` 时额外逐条输出原始 `stream_event` |

无头协议常用参数（与服务端长任务 / 智能伙伴调用兼容）：

```text
-p --verbose --output-format stream-json --include-partial-messages
--setting-sources "" --strict-mcp-config --no-session-persistence
--system-prompt-file <file> --append-system-prompt-file <file>
--tools "" --mcp-config <file> --allowedTools "mcp__standby__reply mcp__standby__ask"
--max-turns <n> --max-budget-usd <n> --json-schema <schema>
```

- `--json-schema`：注册合成工具 `StructuredOutput`，模型调用时按 schema 校验入参；成功后在 `result.structured_output` 返回对象并结束本轮。校验失败会把错误作为 `tool_result` 返回让模型重试（默认最多 5 次，`SESSIONDAE_STRUCTURED_OUTPUT_RETRIES` 可调）；模型一直不调用工具会追加提醒重试。
- `--include-partial-messages`：输出 `{"type":"stream_event","event":<原始 SSE 事件>,"session_id":...,"parent_tool_use_id":null,"uuid":...}`，供回复流式抽取。
- `--tools`：内建工具白名单（逗号/空白分隔）；`--tools ""` 禁用全部内建工具（含 Skill），但 MCP 工具与 `StructuredOutput` 仍可用。
- `--allowedTools` / `--disallowedTools`（也接受 `--allowed-tools` / `--disallowed-tools`）：权限 allow/deny 规则，支持 `Tool`、`Bash(git diff:*)`、`mcp__server__*` 等；裸工具名出现在 `--disallowedTools` 时还会从工具定义中移除。
- `--system-prompt` / `--system-prompt-file` 覆盖系统提示；`--append-system-prompt` / `--append-system-prompt-file` 追加；`--bare` 跳过 `AGENTS.md` / `CLAUDE.md` 自动发现。
- `--max-turns` 限制工具循环轮次（到达后进入收尾模式，不带工具生成最终回答；`result.subtype` 为 `error_max_turns`、`is_error: true`、退出码 1）；`--max-budget-usd` 在累计费用超限时停止（`error_max_budget_usd`）；结构化输出校验重试耗尽为 `error_max_structured_output_retries`。`CLAUDE_CODE_EFFORT_LEVEL` 环境变量（服务端长任务 / 智能伙伴会注入）在未传 `--effort` 时生效。
- `--session-id` 指定新会话 id；`--resume <id>` / `--continue` 恢复历史；`-c` 等价 `--continue`。

退出码：`0` 成功；`1` 配置/请求/校验失败或中断（`result.subtype` 为 `interrupted` / `error`）。

## 4. 内建工具与权限

默认内建工具：`Bash`、`Read`、`Write`、`Edit`、`Glob`、`Grep`；配置了可被模型调用的技能时追加 `Skill`；团队会话（见 §5）追加 `TaskCreate`、`TaskList`、`TaskGet`、`TaskUpdate`、`SendMessage`、`SpawnTeammate`；需要 `--json-schema` 时追加 `StructuredOutput`；`--mcp-config` 中的工具以 `mcp__<server>__<tool>` 暴露。

- **Bash**：优先使用 Git Bash（Windows）/系统 shell；带超时、中断杀进程树、输出截断；权限判定内置只读命令分类（`ls/cat/git status/git diff/...` 自动放行，重定向/命令替换/`sed -i`/`git push` 等视为写操作）。
- **Read/Write/Edit/Glob/Grep**：Read 带行号与 offset/limit；Write 自动建父目录；Edit 要求 `old_string` 唯一或 `replace_all`；Glob 支持 `**`/花括号/字符类；Grep 支持 `content` / `files_with_matches` / `count` 与 `-i`、`head_limit`。
- **Skill**：按需加载技能完整正文与目录（详见下一节），支持 `disable-model-invocation`、参数替换与目录变量。
- **StructuredOutput**：仅在 `--json-schema` 时出现，自带 JSON Schema 轻量校验器（type/properties/required/additionalProperties/items/enum/const/anyOf/oneOf/allOf/pattern/数值与长度范围/$ref 等常用关键字）。

权限模式：`default`、`acceptEdits`、`plan`、`bypassPermissions`、`dontAsk`（`--permission-mode` 或 `--dangerously-skip-permissions`；`--allow-dangerously-skip-permissions` 打开切换能力）。工作区根为 `cwd` + 所有 `--add-dir`：

- 工作区内只读工具/只读 Bash、`Skill`、`StructuredOutput` 与 6 个团队工具（`TaskCreate`/`TaskList`/`TaskGet`/`TaskUpdate`/`SendMessage`/`SpawnTeammate`）自动放行（`deny` 规则仍优先）；
- 写文件：default 需确认，acceptEdits 工作区内自动放行，plan 拒绝，bypass 全放行；工作区外读写均需确认（bypass 除外）；
- `dontAsk`（隔离会话/工作项使用）：永不弹出确认，只放行只读操作与 `permissions.allow` 规则命中的调用，其余一律拒绝；规则支持 `Edit(<workspace>/**)`（覆盖 Write/Edit，绝对路径按真实路径匹配防 symlink 越界）、`Bash(cmd:*)`（复合命令要求每个子命令都命中允许规则或为只读）、`mcp__server__*` 等；`deny` 规则优先且对 Bash 任一子命令命中即拒绝，含重定向/命令替换的子命令不能仅凭前缀允许规则放行；
- 非交互模式（`-p`）没有交互确认渠道，需要确认的操作默认拒绝，除非有 allow 规则或 bypass；
- `--settings <file>` 支持 `permissions.defaultMode` / `permissions.allow` / `permissions.deny`（简单规则语法，与命令行规则合并）；
- 交互模式下选择「本会话始终允许 <tool>」会记住到会话结束。

## 5. Agent Teams 协作

服务端 `team-spawner.mjs` 拉起 lead / member 会话时向 PTY 注入 7 个 `SESSIONDAE_TEAM_*` 环境变量；自有 CLI 在**全部合法**时进入团队模式，否则保持普通会话（部分缺失/非法输出一条 stderr 告警并禁用团队功能，不阻塞启动）。

| 变量 | 说明 |
|---|---|
| `SESSIONDAE_TEAM_ID` | 团队 id |
| `SESSIONDAE_AGENT_ID` | 本会话的稳定 agent_id |
| `SESSIONDAE_AGENT_ROLE` | `lead` 或 `member` |
| `SESSIONDAE_TEAM_DIR` | 团队目录 `~/.claude/teams/<team_id>/` |
| `SESSIONDAE_WEB_PORT` | 本机服务端口（团队 loopback 接口 + `/<团队名>` 斜杠命令） |
| `SESSIONDAE_TEAM_TOKEN` | 团队令牌（`X-SessionDae-Team-Token`） |
| `SESSIONDAE_SESSION_ID` | PTY 会话 id（启动时 `re-register` 上报） |

- **启动准备**：首轮对话前 `GET /api/teams/:id`（带 `X-SessionDae-Team-Token`、`X-SessionDae-Agent-Id`、存在时的 `x-sessiondae-local-token`）解析自身 `agent_name` / 角色 / 成员名单，并 `POST /api/teams/:id/re-register` 上报当前 `session_id`；团队已解散、自身不在成员列表或接口失败时输出告警并降级为普通会话（不注册团队工具、不注入团队提示）。
- **系统提示**：团队模式下追加「# Agent Teams 协作」段（团队名、`team_id`、工作区、自身名称与角色、成员名册、协作规则与 lead 权限）；即使用 `--system-prompt` 覆盖，团队段仍会追加；非团队会话的工具列表、系统提示与输入行为与普通会话完全一致。
- **团队工具**（仅团队会话注册；权限管理器自动放行，包括 `default` / `dontAsk` 模式，不弹确认；`--tools` 白名单与 `--disallowedTools` 同样作用于这些工具；接口错误以 `is_error` 的 `tool_result` 返回并包含可读原因如 `not_lead`）：

| 工具 | 作用 |
|---|---|
| `TaskCreate{subject,description}` | 创建共享任务（lead），返回任务 id 与标题 |
| `TaskList{}` | 列出任务 id、状态、负责人、标题、描述与依赖 |
| `TaskGet{taskId}` | 查询单个任务详情；不存在时报错 |
| `TaskUpdate{taskId,status?,subject?,description?,owner?,addBlockedBy?,addBlocks?,result_summary?,artifact_paths?}` | `status:"in_progress"` 认领；`completed`/`failed` 提交结果；`deleted` 删除；`pending` 不支持重置并报错；`subject`/`description` 更新字段；`owner` 接受成员名/agent_id/`lead` 并解析为 `assigned_to`（空串取消指派）；`addBlockedBy` 把任务 id 并入 `dependencies`；`addBlocks` 为对应任务追加当前任务依赖（字段更新由服务端校验仅 lead 可执行） |
| `SendMessage{to,message,summary?}` | 发送队友消息：成员名（不区分大小写）、`lead` 或 `"*"`（除自己外全部成员）；结果文本区分已送达与失败成员及原因 |
| `SpawnTeammate{agent_name,agent_id?}` | 添加队友（lead）；缺少 `agent_id` 时由 CLI 生成 UUID，成功后刷新本地成员名单 |

- **任务心跳与释放**：认领成功后每 60 秒发送一次心跳（`SESSIONDAE_TEAM_HEARTBEAT_MS` 可覆盖）；提交（`completed`/`failed`）或释放后停止心跳；已持有任务 A 时认领任务 B 会先调用 `/leave {current_task_id:A}` 释放 A（回到 pending）再认领 B；删除当前持有任务也会清空本地状态与心跳。
- **队友消息**：其他成员发送的消息以如下格式注入目标会话 PTY，并作为普通用户消息进入对话（交互模式下若到达时正在运行/等待权限确认，按上面的队列/对话框规则延后处理）：

```text
<teammate-message teammate_id="<from_agent_id>" from="<from_name>" role="lead|member" team="<team_name>" message_id="<id>">
<content>
</teammate-message>
```

  属性值做 XML 转义，正文中的字面量 `</teammate-message>` 会被转义防止逃逸；收到消息后直接处理内容，并用 `SendMessage` 回复消息 `from` 属性中的成员名。
- **斜杠团队命令**：任意会话（不要求团队环境）可输入 `/<团队名> <prompt>`：CLI 查询 `GET /api/teams` 查找同名 active 团队，并把 prompt（非空、≤8 KiB）POST 到 `/api/teams/:id/tasks-loopback` 排队给团队 lead（不要求 team token，仅本机 loopback）；仅输入 `/<团队名>` 输出用法提示；没有同名 active 团队时保持原有「未知命令」提示；与内置斜杠命令同名时内置命令优先。
- **退出清理**：`/exit`、Ctrl-D、stdin 关闭、SIGINT/SIGTERM 以及 `-p` 模式结束时会停止心跳并调用 `POST /api/teams/:id/leave`（携带 `current_task_id`；无任务时也调用），把仍持有的任务回滚为 pending。
- **无头 `-p` 模式**：同样准备团队上下文、注册团队工具并在结束时 `leave`；`--output-format stream-json` 的 `system/init` 工具列表包含 6 个团队工具。Web 端侧栏「团队」入口可创建/查看/更换 lead/解散团队。

## 6. 技能（Skills）

技能目录默认 `~/.sessionDae/skills`（`SESSIONDAE_SKILLS_DIR` 覆盖），格式兼容 Claude Code 的 `SKILL.md`：每个技能一个子目录，内含 `SKILL.md`（也可 `skill.md`）；`--plugin-dir <dir>` 会额外扫描 `<dir>/skills` 与 `<dir>/.claude/skills`，同名技能优先自有技能目录。

```text
~/.sessionDae/skills/
  my-skill/
    SKILL.md
    reference.md        # 技能目录里的附带文件，SKILL.md 中可用 ${CLAUDE_SKILL_DIR} 引用
```

支持 frontmatter 字段：`name`、`description`、`when_to_use` / `whenToUse`、`allowed-tools`、`argument-hint`、`arguments`、`user-invocable`、`disable-model-invocation`、`context`（`fork`/`inline`）、`agent`、`model`、`effort`、`shell`、`paths`；正文中的参数替换支持 `$ARGUMENTS`、`$ARGUMENTS[n]`、`$n`（0 起始）、命名参数、`${CLAUDE_SKILL_DIR}` 与 `${CLAUDE_SESSION_ID}`；没有占位符但提供了参数时在末尾追加 `ARGUMENTS: ...`。

- 系统提示只注入技能名与（截断到 250 字符的）描述，不塞入全部正文；
- 模型通过 `Skill` 工具按需加载完整正文；`disable-model-invocation: true` 的技能不进入提示与工具，但交互模式 `/skill <name>` 仍可手动调用；
- 单个技能文件上限 256KB，最多扫描 200 个技能；启动时服务端会确保技能目录存在并打印 `[server] Skills: N skill(s) from <dir>`。

## 7. MCP（stdio）

`--mcp-config` 接受 JSON 文件路径或内联 JSON，格式 `{ "mcpServers": { "<name>": { "command": "...", "args": [...], "env": {...}, "cwd": "...", "disabled": false } } }`，也接受直接以 server 名为键的对象。`command` / `args` / `env` 值 / `cwd` 中的 `${ENV_VAR}` 会从环境变量展开（适合服务端唤醒令牌等机密，不写进命令行）。

- 启动时对每个 server 依次执行 `initialize` → `notifications/initialized` → `tools/list`（支持分页光标，每个 server 上限 200 个工具）；工具名 `mcp__<server>__<tool>`（非法字符替换为 `_`），说明前缀 `[MCP <server>]`；
- 工具调用走 `tools/call`，把 MCP `content`（text/resource/resource_link/image 等）转成文本；`isError: true` 作为工具错误返回给模型；支持 `AbortSignal` 取消（发送 `notifications/cancelled`）；
- 单个 server 启动/握手失败只记录 warning（交互模式启动时显示，`-p` 的 `--verbose` 或 `SESSIONDAE_CLI_DEBUG=1` 时写到 stderr），不阻塞会话；
- MCP 工具需要权限确认或在非交互模式下由 `--allowedTools "mcp__server__*"` / `--dangerously-skip-permissions` 放行；
- 进程退出（`/exit`、Ctrl+D、stdin 关闭、`-p` 结束）时会关闭 MCP 子进程树。

## 8. Agent 循环、上下文与费用

- Anthropic Messages API（`POST {base_url}/v1/messages`）SSE 流式，兼容忽略 `stream` 返回完整 JSON 的网关；支持 text / thinking / signature / tool_use `input_json_delta`；
- 429 / 408 / 409 / 425 / 5xx / 网络错误指数退避重试（尊重 `Retry-After`，最多 3 次）；4xx 鉴权/参数错误直接给出中文可读提示；
- 工具循环默认最多 40 步（`--max-turns` 或 `SESSIONDAE_CLI_MAX_STEPS` 可调，上限 200）；超过后丢弃未配对的 tool_use，进入不带工具的收尾请求；
- 上下文默认 200k（`SESSIONDAE_CONTEXT_LIMIT`），估算超过 82% 自动压缩：调用模型生成摘要（非流式）替换较早历史、保留最近约 30%，并通过 `onNotice` 通知； `/compact` 可手动压缩；压缩失败时退化为截断提示；
- 每轮 usage 累加到会话 meta，发射 OSC 9999（limit/used/cost/cr/cc/it/ot）；费用按 `cli/pricing.json` 单价计算（未命中回退 `default`）；
- 请求失败或 Ctrl+C 中断会回滚内存与会话历史到本轮开始前，避免留下半截 tool_use；会话记录始终与内存一致。

## 9. 常用环境变量

| 变量 | 说明 |
|---|---|
| `SESSIONDAE_CONFIG` | 自有配置文件路径（默认 `~/.sessiondae/.sedae-config.yaml`；也可指向 `.json` 文件，读取两者均兼容，写入按扩展名选择 YAML/JSON） |
| `SESSIONDAE_WEB_DATA_DIR` | 数据目录（默认 `~/.sessionDae`） |
| `SESSIONDAE_CLI_SESSIONS_DIR` | CLI 会话记录目录（默认 `<data_dir>/cli/sessions`） |
| `SESSIONDAE_SKILLS_DIR` | 技能目录（默认 `<data_dir>/skills`） |
| `SESSIONDAE_MODEL_SETTINGS` | 设置页模型选择文件 |
| `SESSIONDAE_CLI_TIMEOUT_MS` | 单次 Messages API 请求超时（默认 600000） |
| `SESSIONDAE_CLI_MAX_STEPS` | 工具循环步数上限（默认 40） |
| `SESSIONDAE_CONTEXT_LIMIT` | 上下文 token 上限（默认 200000，最小 8192） |
| `SESSIONDAE_MAX_TOKENS` | 单次回复 max_tokens（默认 8192） |
| `SESSIONDAE_STRUCTURED_OUTPUT_RETRIES` | `StructuredOutput` 校验失败重试上限（默认 5） |
| `CLAUDE_CODE_EFFORT_LEVEL` | 未传 `--effort` 时的 effort 默认值（服务端长任务/智能伙伴注入，兼容 Claude 环境变量） |
| `SESSIONDAE_PRICING` / `MOCK_CLI_PRICING` | 覆盖价目表 JSON |
| `SESSIONDAE_TEAM_HEARTBEAT_MS` | 团队任务心跳间隔（毫秒，默认 60000；团队模式下认领任务后生效） |
| `SESSIONDAE_TEAM_ID` / `SESSIONDAE_AGENT_ID` / `SESSIONDAE_AGENT_ROLE` / `SESSIONDAE_TEAM_DIR` / `SESSIONDAE_WEB_PORT` / `SESSIONDAE_TEAM_TOKEN` / `SESSIONDAE_SESSION_ID` | 团队模式环境变量（由服务端 `team-spawner` 注入；7 个齐全且合法才启用团队模式，见 §5） |
| `SESSIONDAE_CLI_DEBUG=1` | 输出 MCP warning 等调试信息到 stderr |

## 10. 测试

```bash
node --test cli/__tests__/*.test.mjs
node --test server/__tests__/local-cli-integration.test.mjs server/__tests__/local-cli-dialog.test.mjs
node --test cli/__tests__/team.test.mjs cli/__tests__/team-interactive.test.mjs cli/__tests__/team-cli-e2e.test.mjs
node tools/e2e/run-teams-e2e.mjs     # 系统 Edge 浏览器：侧栏「团队」创建/更换 lead/查看/解散
```

覆盖：参数/输入解析/会话存储、文件与 Bash 工具、技能加载、权限模式、Agent 循环（SSE/非流式/重试/取消/压缩/步数上限/回滚）、MCP stdio、`StructuredOutput`、`stream_event` 无头协议、交互模式 OSC 帧、Agent Teams（环境识别/工具/提示/心跳/消息投递/运行中排队/对话框防误触/斜杠团队命令/真实服务端端到端），以及自有 CLI 与服务端 PTY/权限对话框的集成。
