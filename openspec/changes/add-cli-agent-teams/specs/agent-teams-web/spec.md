# Spec Delta

## Purpose

在 Web 界面提供 Agent Teams 的可见入口与管理能力：创建团队、查看团队与成员、打开团队分屏视图、更换 lead 与解散团队，避免用户手写 WebSocket 消息。

## ADDED Requirements

### Requirement: 侧栏团队入口
应用已认证后，侧栏页脚 SHALL 显示「团队」按钮（与其他页脚按钮同样式，随主题令牌变化）；点击 SHALL 打开团队管理弹层，弹层可通过关闭按钮或点击遮罩关闭。

#### Scenario: 打开团队弹层
- **WHEN** 用户点击侧栏「团队」按钮
- **THEN** 显示团队管理弹层，包含创建团队表单与 active 团队列表

#### Scenario: 关闭弹层
- **WHEN** 用户点击弹层的关闭按钮或遮罩
- **THEN** 弹层关闭

### Requirement: 创建团队
弹层 SHALL 提供创建团队表单：团队名称（必填）、工作区（必填，提供现有会话工作区建议并允许输入）、lead agent（必填，来自 `GET /api/agents` 的 agent 列表）、成员（多选 agent 列表，可空）、`max_members`（可选）。提交 SHALL 通过 WS 发送 `team-create` 消息；缺少必填项时 MUST 在表单内提示且不发送；`team-created` 到达后列表 SHALL 出现新团队并给出成功提示；服务端返回 `error` 时 MUST 展示可读错误且不关闭弹层。

#### Scenario: 成功创建团队
- **WHEN** 用户填写团队名称、工作区、lead agent 与成员后点击创建
- **THEN** 发送包含 `type:"team-create"` 及对应字段的 WS 消息；收到 `team-created` 后团队出现在列表中

#### Scenario: 缺少必填项
- **WHEN** 用户未填写团队名称或工作区或 lead agent 就提交
- **THEN** 表单内显示必填提示，不发送任何 WS 消息

#### Scenario: 服务端错误提示
- **WHEN** 服务端返回 `error` 消息（如 lead agent 不存在导致创建失败）
- **THEN** 弹层显示错误文本且保持打开

### Requirement: 团队列表与管理
弹层 SHALL 展示所有 active 团队（名称、lead、成员）并随 `team-*` WS 广播实时更新；每个团队 SHALL 支持：打开团队分屏视图（`OpenTeamInPanes`/`Viewing team:` 顶栏）、更换 leader（从当前成员中选择后调用 `ReassignLead`，含自动获取 `team_token`）、解散团队（需确认，确认后调用 `DissolveTeam`）；无 active 团队时显示空状态提示；操作失败 SHALL 展示错误信息。

#### Scenario: 列表渲染与实时更新
- **WHEN** 弹层打开且有 active 团队，随后收到 `team-member-added` 或 `team-lead-changed`
- **THEN** 列表对应团队的成员/lead 显示实时更新

#### Scenario: 更换 leader
- **WHEN** 用户选择某团队的成员作为新 lead 并确认
- **THEN** 调用 `/api/teams/:id/reassign-lead` 携带 team token 与 `new_lead_agent_id`，成功后列表 lead 更新

#### Scenario: 解散团队
- **WHEN** 用户在确认后选择解散某团队
- **THEN** 调用 `/api/teams/:id/dissolve`，团队状态变为 dissolved 并从 active 列表中移除

#### Scenario: 无团队空状态
- **WHEN** 当前没有 active 团队
- **THEN** 弹层显示空状态提示文本
