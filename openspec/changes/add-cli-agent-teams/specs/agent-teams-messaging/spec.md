# Spec Delta

## Purpose

为 Agent Teams 提供成员间的异步消息（发送、存储、查询、投递到目标成员会话）以及任务字段更新/删除能力，使成员 CLI 能够互相沟通并共同维护共享任务列表。

## ADDED Requirements

### Requirement: 队友消息发送与持久化
系统 SHALL 提供 loopback-only 的 `POST /api/teams/:id/messages`（需 `X-SessionDae-Team-Token` 与 `X-SessionDae-Agent-Id`，调用者必须是该团队成员）。请求体接受 `{ to, message }`（`content` 可作别名，`summary` 可选）；`to` 支持成员名（不区分大小写）、成员 `agent_id`、`lead` 别名或 `"*"` 广播。消息 SHALL 持久化到 `<team_dir>/messages.jsonl`（递增 `seq`）并在 `events.log` 追加 `team_message` 审计，响应返回 `message_id`、`seq`、`delivered[]`、`failed[]`。

#### Scenario: 发送消息给指定成员
- **WHEN** 团队成员 A 以 `to: "worker-b"` 调用消息接口发送合法消息
- **THEN** 返回 200 与 `message_id/seq/delivered`，`messages.jsonl` 追加带递增 seq 的记录，`events.log` 追加 `team_message`

#### Scenario: 广播消息排除发送者
- **WHEN** 成员 A 以 `to: "*"` 发送消息
- **THEN** 除 A 以外的所有成员都被列为投递目标，`delivered` 列出这些成员

#### Scenario: lead 别名
- **WHEN** 成员以 `to: "lead"` 发送消息且团队中没有名为 lead 的成员
- **THEN** 消息投递给 `meta.lead_agent_id` 对应的会话

#### Scenario: 按 agent_id 发送
- **WHEN** 成员以 `to: <另一成员的 agent_id>` 发送消息
- **THEN** 消息投递给该成员会话

### Requirement: 队友消息注入格式与失败处理
系统 SHALL 将每条消息以 `<teammate-message teammate_id="…" from="…" role="…" team="…" message_id="…">正文</teammate-message>` 文本投递到目标成员会话 PTY。属性值 SHALL 做 XML 转义，正文中的字面量 `</teammate-message>` MUST 被转义以防逃逸。目标会话不存在或不可用时 SHALL 记入 `failed[]`（原因 `session_not_alive` 等）且不影响其他目标，接口仍返回 200。

#### Scenario: 注入文本格式
- **WHEN** 成员 A 向成员 B 发送消息
- **THEN** B 的会话 PTY 收到以 `<teammate-message ` 开头、包含 `from="A"` 与正文及闭合标签的整行提交

#### Scenario: 标签转义
- **WHEN** 消息正文包含字面量 `</teammate-message>`
- **THEN** 注入文本中该字面量被转义，不破坏外层标签结构

#### Scenario: 目标会话不可用
- **WHEN** 目标成员会话的 PTY 不存在或已退出
- **THEN** 接口仍返回 200 并记录消息，`failed` 中包含该成员与原因 `session_not_alive`

### Requirement: 队友消息参数校验与访问拒绝
消息接口 MUST 拒绝非法请求：内容为空或超过 32 KiB、发送给自己、未知接收者或无任何目标返回 400；调用者不在 `member_sessions` 返回 403；非 loopback、token 不匹配或 token 所属团队与 URL 不一致返回 404；被拒绝的请求 MUST NOT 写入消息文件或投递。

#### Scenario: 给自己发消息被拒绝
- **WHEN** 成员 A 以 `to: "A"`（自己的名字）发送消息
- **THEN** 返回 400 且不写入消息文件、不投递

#### Scenario: 未知接收者
- **WHEN** 成员以 `to: "nobody"` 发送消息
- **THEN** 返回 400，不写入消息文件

#### Scenario: 非成员发送被拒绝
- **WHEN** 不在 `member_sessions` 中的 `agent_id` 携带有效 team token 调用消息接口
- **THEN** 返回 403

#### Scenario: 内容为空或超长
- **WHEN** 消息内容为空或超过 32 KiB
- **THEN** 返回 400 且不写入消息文件

#### Scenario: token 或路径非法
- **WHEN** 请求不带 team token、token 属于其他团队或来自非 loopback 地址
- **THEN** 返回 404

### Requirement: 队友消息查询
系统 SHALL 提供 loopback-only 的 `GET /api/teams/:id/messages` 接口（需 team token），支持 `after`（seq，默认 0）与 `limit`（默认 50，最大 200）查询参数，返回按 `seq` 升序且 `seq > after` 的最多 `limit` 条消息与 `next_seq`（最后一条的 seq 或原 `after`）；解析损坏的 JSONL 行时 MUST 跳过该行而不抛错。

#### Scenario: 增量查询
- **WHEN** 团队已有 seq 1..5 的消息，客户端以 `after=3&limit=10` 查询
- **THEN** 返回 seq 4 与 5 的消息，`next_seq` 为 5

#### Scenario: 默认与上限
- **WHEN** 不传 limit 或传入超过 200 的 limit
- **THEN** 分别按 50 与 200 条上限返回

#### Scenario: 损坏行跳过
- **WHEN** `messages.jsonl` 中混入无法解析的行
- **THEN** 查询忽略损坏行并正常返回其余消息

### Requirement: 任务字段更新
系统 SHALL 提供 loopback-only 的 `POST /api/teams/:id/tasks/:tid/update` 接口（需 team token 与成员 `X-SessionDae-Agent-Id`），仅 `meta.lead_agent_id` 可调用（其他成员 403 `not_lead`，非成员 403）。接口 SHALL 接受可选字段 `title`（或 `subject`，非空字符串）、`description`（字符串）、`assigned_to`（成员 `agent_id` 或 `null`）、`dependencies`（任务 id 数组），在任务存储锁内原子更新 `tasks.json` 并追加 `task_updated` 审计事件；若请求包含 `status` 字段 MUST 返回 400 提示改用 claim/submit 接口。校验失败情形：任务不存在、标题为空、`assigned_to` 不是当前团队成员、依赖任务不存在、依赖包含自身或形成环，均返回 400 且不改写任务文件。

#### Scenario: lead 更新标题与描述
- **WHEN** lead 以 `{title, description}` 调用更新接口
- **THEN** 返回 200 与更新后的任务，`tasks.json` 中该任务字段更新，`events.log` 追加 `task_updated`

#### Scenario: 指派与取消指派
- **WHEN** lead 以 `assigned_to: <成员 agent_id>` 更新任务
- **THEN** 任务 `assigned_to` 变为该成员；传 `null` 时清空指派

#### Scenario: 依赖校验
- **WHEN** lead 更新 `dependencies` 指向不存在的任务、自身或会形成环的依赖
- **THEN** 返回 400（依赖不存在/自依赖/成环），任务保持原样

#### Scenario: 非 lead 更新被拒绝
- **WHEN** 普通成员调用更新接口
- **THEN** 返回 403 `not_lead`

#### Scenario: 试图通过更新接口改状态
- **WHEN** 请求体包含 `status`
- **THEN** 返回 400 且不修改任务

### Requirement: 任务删除
系统 SHALL 提供 loopback-only 的 `POST /api/teams/:id/tasks/:tid/delete` 接口（需 team token，仅 lead 可调用）。若存在其他任务的 `dependencies` 引用该任务，MUST 返回 400 `has_dependents` 且不修改任务列表；否则从 `tasks.json` 移除该任务、追加 `task_deleted` 审计事件并立即广播 `team-task-removed`。

#### Scenario: 删除无依赖任务
- **WHEN** lead 删除一个没有其他任务依赖的任务
- **THEN** 返回 200，任务从 `tasks.json` 移除，广播 `team-task-removed`

#### Scenario: 有依赖者时拒绝删除
- **WHEN** 任务 X 被任务 Y 的 `dependencies` 引用，lead 尝试删除 X
- **THEN** 返回 400 `has_dependents`，`tasks.json` 不变

#### Scenario: 非 lead 删除被拒绝
- **WHEN** 普通成员调用删除接口
- **THEN** 返回 403 `not_lead`
