# Proposal

## Why

服务端已经实现了 Agent Teams 的完整基础设施（团队存储、生命周期、任务列表、loopback API、WebSocket 广播与前端任务面板），但项目自有 CLI（`cli/`）完全没有接入团队协议：不读取 7 个 `SESSIONDAE_TEAM_*` 环境变量、没有团队工具、不调用团队接口、不处理 `<teammate-message>`，导致团队会话被拉起后成员「不知道自己在团队里」，任务无人认领/提交、成员之间也无法沟通。同时后端缺少成员间消息接口与任务字段更新/删除接口，前端也没有创建团队/管理团队的入口，整条协作链路对用户不可用。

## What Changes

- **服务端**
  - 新增队友消息存储与接口：`POST /api/teams/:id/messages`（loopback + team token，发送给成员名 / `lead` / `*` 广播，持久化到 `<team_dir>/messages.jsonl` + `events.log` 审计，并以 `<teammate-message …>` 用户消息形式投递到目标成员 PTY）、`GET /api/teams/:id/messages`（按 seq 增量拉取）；
  - 新增任务更新 / 删除接口：`POST /api/teams/:id/tasks/:tid/update`（lead 修改标题/描述/指派/依赖，含依赖存在性与成环校验）、`POST /api/teams/:id/tasks/:tid/delete`（lead 删除无依赖者的任务并广播移除）。
- **自有 CLI（`cli/`）**
  - 新增 `cli/src/team/`：环境变量解析与校验（7 个 `SESSIONDAE_TEAM_*`，全有或全无）、团队 loopback API 客户端（带 team token / agent id / local-token 头）、团队运行时状态（成员名单、当前任务、心跳定时器、离开清理）、团队系统提示、团队工具；
  - 新增 6 个内建工具（仅团队会话可见）：`TaskCreate`、`TaskList`、`TaskGet`、`TaskUpdate`（claim / submit / 字段更新 / 删除）、`SendMessage`、`SpawnTeammate`；权限管理器自动放行；
  - 启动时拉取团队元数据、解析自身 agent 名称/角色、`re-register` 校正 session_id；系统提示追加团队协作说明与成员名单；
  - 交互模式：运行中收到的整行输入（含 `<teammate-message>`）进入队列，当前回合结束后按 FIFO 自动处理；权限对话框期间到达的 teammate 消息被缓冲，不会误触数字选择或回车确认；支持 `/<团队名> <prompt>` 斜杠命令把任务排入团队（`tasks-loopback`）；退出时停止心跳并 `leave` 释放任务；`-p` 无头模式同样支持团队工具并在结束时清理。
- **Web 前端**
  - 侧栏页脚新增「团队」入口（手写组件 `client/src/features/teams/TeamLauncher.tsx`）：创建团队（名称/工作区/lead agent/成员/max_members，通过 WS `team-create`）、查看 active 团队与成员、打开团队分屏视图、更换 leader、解散团队；
- **测试与文档**
  - 服务端新增团队消息/任务更新删除的单测与路由测试；CLI 新增团队环境/工具/提示/消息队列/端到端集成测试；前端构建与类型检查；更新 `docs/cli.md`、`docs/protocol.md`、`docs/desktop.md`（如涉及）与 `README.md`。
- 非团队会话（无 `SESSIONDAE_TEAM_*` 环境变量）的工具列表、系统提示、输入行为必须与改动前完全一致。

## Capabilities

### New Capabilities

- `agent-teams-messaging`: 服务端队友消息存储/发送/查询与投递、任务字段更新与删除接口及其鉴权、审计行为
- `cli-agent-teams`: 自有 CLI 的团队环境识别、团队上下文准备、团队工具、团队提示、运行中消息排队、teammate-message 处理、`/<团队名>` 斜杠命令与退出清理
- `agent-teams-web`: Web 侧栏「团队」入口、创建团队表单、团队列表与成员管理（查看分屏 / 更换 leader / 解散）

### Modified Capabilities

（无）

## Impact

- 服务端：新增 `server/services/team-message-store.mjs`；修改 `server/services/team-task-store.mjs`（`UpdateTask` / `DeleteTask`）、`server/routes/team-api.mjs`（3 个新端点）；新增测试 `server/__tests__/team-collab-api.test.mjs`
- CLI：修改 `cli/src/config.mjs`、`cli/src/agent/loop.mjs`、`cli/src/agent/prompt.mjs`、`cli/src/tools/registry.mjs`、`cli/src/tools/permissions.mjs`、`cli/src/app/interactive.mjs`、`cli/src/app/print.mjs`；新增 `cli/src/team/{env,client,state,tools,prompt,session}.mjs`；新增测试 `cli/__tests__/team-*.test.mjs`
- 前端：新增 `client/src/features/teams/TeamLauncher.tsx`；修改 `client/src/modules/sessions/part-1.ts`（挂载入口）
- 文档：`docs/cli.md`、`docs/protocol.md`、`README.md`
- 不改变既有团队接口语义与既有非团队会话行为；不引入外部依赖
