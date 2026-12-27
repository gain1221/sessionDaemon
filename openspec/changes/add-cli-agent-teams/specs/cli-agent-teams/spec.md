# Spec Delta

## Purpose

让项目自有 CLI（`cli/`）真正参与 Agent Teams 协作：识别团队环境、注册任务/消息/加人工具、注入团队提示、维护心跳与退出清理，并正确处理运行中收到的 teammate 消息与 `/<团队名>` 斜杠命令。

## ADDED Requirements

### Requirement: 团队环境识别
CLI 启动时 SHALL 读取并校验 7 个环境变量 `SESSIONDAE_TEAM_ID`、`SESSIONDAE_AGENT_ID`、`SESSIONDAE_AGENT_ROLE`（lead 或 member）、`SESSIONDAE_TEAM_DIR`、`SESSIONDAE_WEB_PORT`（1–65535）、`SESSIONDAE_TEAM_TOKEN`、`SESSIONDAE_SESSION_ID`。全部缺失时 CLI MUST 保持非团队行为（工具列表、系统提示、输入处理与改动前一致）。部分缺失或非法时 CLI SHALL 禁用团队功能并向 stderr 输出一条告警，但不得崩溃或阻止正常对话。

#### Scenario: 完整团队环境启用团队模式
- **WHEN** CLI 以完整合法的 7 个团队环境变量启动
- **THEN** 进入团队模式：注册团队工具、追加团队系统提示、启动时执行团队上下文准备

#### Scenario: 无团队环境行为不变
- **WHEN** CLI 在没有 `SESSIONDAE_TEAM_*` 环境变量的情况下启动
- **THEN** 工具定义与系统提示与改动前完全一致，不包含任何团队工具或团队提示文本

#### Scenario: 部分环境变量被忽略并告警
- **WHEN** 仅设置了部分 `SESSIONDAE_TEAM_*`（例如缺 token 或 role 非法）
- **THEN** stderr 输出包含 `SESSIONDAE_TEAM` 的告警，CLI 以非团队模式继续工作

### Requirement: 团队上下文准备
团队模式下 CLI SHALL 在首轮对话前拉取 `GET /api/teams/:id` 解析自己的 `agent_name`、角色（`lead`/`member`）与成员名单，并调用 `POST /api/teams/:id/re-register` 上报当前 `session_id`。团队不存在、自身不在成员列表或接口请求失败时 CLI MUST 降级为普通会话（不注册团队工具、不加团队提示）并输出告警，不阻塞启动。

#### Scenario: 成功准备团队上下文
- **WHEN** 团队会话启动且 `GET /api/teams/:id` 返回包含自身 `agent_id` 的成员列表
- **THEN** CLI 记录团队名、自身名称与角色、全部成员名单，并完成一次 re-register 调用（携带 agent_id 与 session_id）

#### Scenario: 团队已解散或接口不可达
- **WHEN** 团队接口返回 404 或网络失败
- **THEN** CLI 输出告警并以普通会话继续运行

### Requirement: 团队工具注册与权限
团队模式下内建工具 SHALL 追加 `TaskCreate`、`TaskList`、`TaskGet`、`TaskUpdate`、`SendMessage`、`SpawnTeammate`；`--tools` 白名单、`--disallowedTools` 与 agent 定义的工具过滤 MUST 同样作用于这些工具。权限管理器 SHALL 自动放行这 6 个团队工具（包括 `dontAsk` 模式，不弹确认）。接口错误 MUST 作为 `is_error` 的 `tool_result` 返回，并包含可读原因（如 `not_lead`）。

#### Scenario: 团队会话工具列表包含团队工具
- **WHEN** 团队会话进入运行（包括 `-p --output-format stream-json`）
- **THEN** 工具定义与 init 事件的 tools 中包含 `TaskCreate`、`TaskList`、`TaskGet`、`TaskUpdate`、`SendMessage`、`SpawnTeammate`

#### Scenario: 非团队会话不出现团队工具
- **WHEN** 非团队会话构造工具列表
- **THEN** 工具列表中不存在任何团队工具，数量与改动前一致

#### Scenario: 过滤规则生效
- **WHEN** 团队会话使用 `--tools "TaskList SendMessage"` 或 `--disallowedTools TaskCreate`
- **THEN** 只保留/仅移除对应工具

#### Scenario: 权限自动放行
- **WHEN** 模型调用团队工具且权限模式为 default 或 dontAsk
- **THEN** 权限管理器直接返回允许，不弹出确认对话框

#### Scenario: 服务端错误转成工具错误
- **WHEN** 非 lead 成员调用 `TaskCreate` 且服务端返回 403 `not_lead`
- **THEN** 工具结果标记 `is_error`，文本包含「只有 lead」或 `not_lead` 说明

### Requirement: 任务工具注册与基本行为
团队工具 SHALL 映射到服务端团队接口：`TaskCreate{subject,description}` 创建任务并返回任务 id 与标题；`TaskList` 返回任务 id、状态、负责人、标题、描述与依赖；`TaskGet{taskId}` 返回单任务详情，不存在时报错。

#### Scenario: 创建与列出任务
- **WHEN** lead 调用 `TaskCreate{subject:"实现登录", description:"..."}` 后再调用 `TaskList`
- **THEN** 返回新任务 id；TaskList 文本包含该 id、`pending`、标题与描述

#### Scenario: 查询不存在的任务
- **WHEN** 调用 `TaskGet{taskId:"no-such-id"}`
- **THEN** 返回工具错误，提示任务不存在

### Requirement: 任务认领、提交与心跳
`TaskUpdate` 的 `status` SHALL 映射为：`in_progress` → claim；`completed`/`failed` → submit（可带 `result_summary`、`artifact_paths`）；`deleted` → 删除；`pending` MUST 报错说明不支持重置。claim 成功后 CLI SHALL 每 60 秒（`SESSIONDAE_TEAM_HEARTBEAT_MS` 可覆盖）为该任务发送心跳，submit 或释放后 MUST 停止心跳；已持有任务 A 时认领任务 B SHALL 先释放 A（回到 pending）。

#### Scenario: 认领并提交任务
- **WHEN** 成员对 pending 任务调用 `TaskUpdate{taskId, status:"in_progress"}`，随后调用 `TaskUpdate{taskId, status:"completed", result_summary:"已修复"}`
- **THEN** 服务端任务状态依次变为 in_progress（assigned_to=该成员）与 completed，期间按间隔发送心跳，提交后心跳停止

#### Scenario: 提交失败状态
- **WHEN** 成员对已认领任务调用 `TaskUpdate{taskId, status:"failed"}`
- **THEN** 服务端任务状态变为 failed，心跳停止

#### Scenario: 认领新任务前释放旧任务
- **WHEN** 成员已持有任务 A，又对任务 B 调用 claim
- **THEN** CLI 先释放任务 A（回到 pending），再认领任务 B

#### Scenario: 不支持重置为 pending
- **WHEN** 调用 `TaskUpdate{taskId, status:"pending"}`
- **THEN** 返回工具错误，说明不支持重置为 pending

### Requirement: 任务字段更新与删除工具
`TaskUpdate` 的非状态字段 SHALL 通过任务更新/删除接口写入：`subject`/`description` 更新字段；`owner` 接受成员名或 agent_id 并解析为 `assigned_to`；`addBlockedBy` 把任务 id 并入 `dependencies`；`addBlocks` 为对应任务追加当前任务依赖；`status:"deleted"` 调用删除接口；服务端权限/依赖错误 MUST 透传为工具错误。

#### Scenario: 通过 owner 指派
- **WHEN** lead 调用 `TaskUpdate{taskId, owner:"worker-b"}`
- **THEN** 对应任务 `assigned_to` 变为该成员 agent_id

#### Scenario: 追加依赖
- **WHEN** lead 调用 `TaskUpdate{taskId, addBlockedBy:[otherId]}`
- **THEN** 对应任务 `dependencies` 包含 otherId

#### Scenario: 删除任务
- **WHEN** lead 调用 `TaskUpdate{taskId, status:"deleted"}`
- **THEN** 服务端删除该任务；若存在依赖者则返回工具错误

#### Scenario: 非 lead 更新字段被拒绝
- **WHEN** 普通成员调用 `TaskUpdate{taskId, subject:"x"}`
- **THEN** 工具返回错误，文本包含 `not_lead` 说明

### Requirement: SendMessage 工具
`SendMessage{to, message, summary?}` SHALL 调用 `POST /api/teams/:id/messages`，支持成员名（不区分大小写）、`lead` 与 `"*"` 广播；结果文本 SHALL 列出成功送达与失败的成员（含失败原因）；接口错误 MUST 以工具错误返回。

#### Scenario: 点对点发送
- **WHEN** lead 调用 `SendMessage{to:"worker-a", message:"开始任务 1"}`
- **THEN** 返回成功文本并列出已送达成员 `worker-a`

#### Scenario: 广播与部分失败
- **WHEN** 成员调用 `SendMessage{to:"*", message:"同步进度"}` 且部分成员会话不可用
- **THEN** 结果文本区分已送达与失败成员及原因

#### Scenario: 未知成员
- **WHEN** 调用 `SendMessage{to:"ghost", message:"hi"}`
- **THEN** 工具返回错误并提示未知接收者

### Requirement: SpawnTeammate 工具
`SpawnTeammate{agent_name, agent_id?}` SHALL 调用 `POST /api/teams/:id/spawn`（缺少 `agent_id` 时由 CLI 生成 UUID），成功后返回新成员信息并刷新本地成员名单，使后续 `SendMessage`/`owner` 能识别新成员；服务端 `not_lead`、成员重复、超过 `max_members` 等错误 MUST 透传为工具错误。

#### Scenario: lead 添加队友
- **WHEN** lead 调用 `SpawnTeammate{agent_name:"worker-c"}`
- **THEN** 调用 `/spawn` 成功，返回包含 `agent_name`、`agent_id`、`session_id` 的成员信息，本地成员名单包含 worker-c

#### Scenario: 非 lead 添加队友
- **WHEN** 普通成员调用 `SpawnTeammate`
- **THEN** 工具返回错误，文本包含 `not_lead` 说明

### Requirement: 团队系统提示
团队模式下系统提示 SHALL 追加团队协作说明段：团队名称、`team_id`、workspace、自身名称与角色、当前成员名单；说明纯文本输出其他成员不可见必须使用 `SendMessage`、任务协作流程（`TaskList` / `TaskUpdate` 认领与提交并填写 `result_summary`）、仅 lead 可创建/修改/删除任务与加人、收到 `<teammate-message>` 时直接处理并用 `SendMessage` 回复对方名字。即使使用 `--system-prompt` 覆盖，团队段仍 SHALL 追加；非团队模式 MUST NOT 追加。

#### Scenario: 团队提示包含身份与规则
- **WHEN** 团队会话构造系统提示
- **THEN** 提示包含团队名、自身 agent 名称与角色、成员名单，以及 `SendMessage`、`TEAM` 任务流程说明

#### Scenario: 覆盖提示时仍追加
- **WHEN** 团队会话以 `--system-prompt "自定义"` 启动
- **THEN** 最终系统提示同时包含自定义内容与团队协作段

### Requirement: 运行中消息排队与 teammate-message 处理
回合运行中收到的整行输入（包括 `<teammate-message>` 消息）MUST 进入待处理队列而不是被丢弃；当前回合正常结束、被中断或出错恢复后，CLI SHALL 按 FIFO 逐条自动处理队列中的输入（斜杠命令走命令处理，其余作为新回合提交）。权限对话框打开期间到达的 `<teammate-message>` 文本 MUST 被缓冲，不得把其中数字当作选项快捷键、也不得因其后续回车确认或取消对话框；该消息 SHALL 在对话框结束且回合结束后排队处理。

#### Scenario: 运行中收到队友消息
- **WHEN** 回合运行中服务端注入 `<teammate-message from="worker-a">…</teammate-message>` 并提交
- **THEN** 当前回合不被中断；当前回合结束后 CLI 自动把该消息作为新一轮用户消息处理

#### Scenario: 多条排队按顺序处理
- **WHEN** 运行中先后收到两条整行消息
- **THEN** 回合结束后按到达顺序依次处理两条消息

#### Scenario: 对话框期间不误触
- **WHEN** 权限确认对话框打开期间注入含数字「1」的 `<teammate-message>` 文本及回车
- **THEN** 对话框保持打开、不选择任何选项，消息被缓冲，待对话框处理与回合结束后再进入队列

### Requirement: 团队斜杠命令
任意会话（不要求团队环境）用户输入 `/<团队名> <prompt>` 时，CLI SHALL 查询 `GET /api/teams` 查找同名 active 团队，并将 prompt（非空、≤8KiB）POST 到 `/api/teams/:id/tasks-loopback`，以系统输出块返回任务 id 或错误；与已内置斜杠命令同名时内置命令优先；未匹配任何团队时保持原有「未知命令」提示。

#### Scenario: 向团队排任务
- **WHEN** 用户输入 `/my-team 检查登录模块` 且存在 active 团队 my-team
- **THEN** 调用 tasks-loopback 提交 prompt，系统输出块包含任务 id

#### Scenario: 缺少 prompt
- **WHEN** 用户仅输入 `/my-team`
- **THEN** 输出用法提示，不调用接口

#### Scenario: 团队不存在
- **WHEN** 用户输入 `/ghost hello` 且没有名为 ghost 的 active 团队
- **THEN** 输出原有「未知命令：/ghost」提示

### Requirement: 退出清理与 loopback 鉴权头
团队会话退出（`/exit`、Ctrl-D、SIGINT/SIGTERM、`-p` 模式结束）时 CLI MUST 停止心跳定时器，并调用 `POST /api/teams/:id/leave` 释放当前持有的任务（携带 `current_task_id`；无任务时也调用以清理）。CLI 所有团队/服务端 loopback HTTP 请求 SHALL 携带 `X-SessionDae-Team-Token`（团队接口）、`X-SessionDae-Agent-Id`（团队接口）以及存在时的 `x-sessiondae-local-token`。

#### Scenario: 退出时释放任务
- **WHEN** 成员持有 in_progress 任务时退出 CLI
- **THEN** 心跳定时器停止，调用 `/leave` 且任务回到 pending

#### Scenario: local token 头
- **WHEN** 环境存在 `SESSIONDAE_LOCAL_TOKEN` 且 CLI 调用团队接口
- **THEN** 请求头包含 `x-sessiondae-local-token`、`x-sessiondae-team-token`、`x-sessiondae-agent-id`
