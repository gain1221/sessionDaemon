# Tasks

## 1. 服务端：队友消息与任务更新/删除

- [x] 1.1 新增 `server/services/team-message-store.mjs`：`AppendMessage`（per-team 互斥 + proper-lockfile，递增 seq、写 `messages.jsonl`，返回记录）与 `ListMessages(team_dir,{after_seq,limit})`（跳过损坏行、按 seq 升序）；验证：随后的 `server/__tests__/team-messaging.test.mjs` 覆盖追加/seq 递增/分页/损坏行
- [x] 1.2 在 `server/services/team-task-store.mjs` 增加 `UpdateTask`（title/description/assigned_to/dependencies，自依赖/不存在/成环校验、`task_updated` 审计）与 `DeleteTask`（`has_dependents` 拒绝、`task_deleted` 审计）；验证：单测覆盖成功、校验失败不改文件、审计事件
- [x] 1.3 在 `server/routes/team-api.mjs` 增加 `POST /api/teams/:id/messages`、`GET /api/teams/:id/messages`（loopback+token+成员校验、收件人解析 `*`/成员名/agent_id/`lead`、内容 ≤32KiB、格式化 `<teammate-message …>` 注入 `SubmitToSession_`、转义、delivered/failed、失败目标不影响其他、messages.jsonl + events.log 审计）；验证：路由测试覆盖 spec 场景（点对点、广播、lead 别名、自己/未知/非成员/空/超长、目标不可用、转义、查询分页）
- [x] 1.4 在 `server/routes/team-api.mjs` 增加 `POST /api/teams/:id/tasks/:tid/update` 与 `POST /api/teams/:id/tasks/:tid/delete`（仅 lead、成员校验、带 status 拒绝、依赖/成环校验、删除后广播 `team-task-removed`）；验证：路由测试覆盖 lead 更新/指派/依赖、非 lead 403、status 400、删除与 `has_dependents`
- [x] 1.5 新增 `server/__tests__/team-messaging.test.mjs`（或拆分文件）：用临时 teams_root + 真实 TeamStore/TeamLifecycle + 假 pty_manager 驱动上述全部用例；验证：`node --test server/__tests__/team-messaging.test.mjs` 全部通过

## 2. CLI：团队核心模块

- [x] 2.1 新增 `cli/src/team/env.mjs`（`GetTeamConfig_(env)` 7 变量校验，返回 config/warning）并接入 `cli/src/config.mjs` 的 `BuildCliConfig_`（`config.team` / `config.team_warning`）；验证：单测覆盖完整/缺失/部分/非法 env，且非团队配置无新增字段影响
- [x] 2.2 新增 `cli/src/team/client.mjs`（fetch 封装：team token、agent id、local-token 头；GetTeam/ListTeams/ListTasks/CreateTask/UpdateTask/DeleteTask/ClaimTask/SubmitTask/Heartbeat/SpawnTeammate/SendMessage/ListMessages/Leave/ReRegister；错误码映射可读信息）；验证：使用假 HTTP 服务的单测校验路径/方法/请求头/错误映射
- [x] 2.3 新增 `cli/src/team/state.mjs`（`CreateTeamRuntime_`：`Prepare_` 拉 meta + 定位自身 + re-register；`Claim_`（先释放旧任务）/`Submit_`/`ClearTask_`/`RefreshMeta_`/`Dispose_`；60s 心跳定时器与 `SESSIONDAE_TEAM_HEARTBEAT_MS` 覆盖）；验证：单测注入 fake client 断言调用顺序、心跳启停、幂等 Dispose
- [x] 2.4 新增 `cli/src/team/tools.mjs`（6 个工具定义 + `ExecuteTeamTool_`：TaskCreate/TaskList/TaskGet/TaskUpdate（claim/submit/字段更新/owner 名称解析/addBlockedBy/addBlocks/deleted，pending 报错）/SendMessage/SpawnTeammate（生成 UUID、刷新成员））；验证：单测用 fake team runtime 覆盖每个工具成功与错误路径
- [x] 2.5 新增 `cli/src/team/prompt.mjs`（`BuildTeamPrompt_(team)`）与 `cli/src/team/session.mjs`（`PrepareTeamSession_(config)`：初始化 runtime、失败降级并告警）；接入 `cli/src/agent/prompt.mjs`（团队段追加，覆盖 `--system-prompt` 也追加，非团队不变）、`cli/src/agent/loop.mjs`（工具注册 `team_enabled`、ExecuteTool_ opts.team）、`cli/src/tools/registry.mjs`（`BuildToolDefinitions_(skills,{team_enabled})` 与 `ExecuteTeamTool_` 分发）、`cli/src/tools/permissions.mjs`（团队工具自动放行）；验证：单测覆盖团队/非团队工具列表与提示、`--tools`/`--disallowedTools` 过滤、dontAsk 放行
- [x] 2.6 接入启动/退出：`cli/src/app/print.mjs`（启动前 `PrepareTeamSession_`、设置 `config.team_prompt`、finally `Dispose_`）；`cli/src/app/interactive.mjs`（启动前准备、`config.team_prompt`、Cleanup_ 中 Dispose_）；验证：`-p` 团队模式可调用团队工具并在结束时调用 leave，`-p` 非团队模式输出与改动前一致

## 3. CLI：交互模式协作体验

- [x] 3.1 在 `cli/src/app/interactive.mjs` 实现运行中整行输入排队：`pending_user_messages`、`HandleRunningEvent_` submit 时已知 `/effort`/`/compact` 保持原处理其余非空文本入队；`FinishTurn_` 末尾与错误恢复回调中 `DrainQueuedInput_()` 按 FIFO 自动处理（`/` 开头走 `HandleSlashCommand_`，其余 `StartTurn_`）；验证：集成测试中运行中注入两条消息，回合结束后依次处理
- [x] 3.2 对话框防误触：`HandleDialogEvent_` 在 text/submit 上缓冲含 `<teammate-message` 的输入并延后入队，不扫描数字、不确认/取消对话框；验证：集成测试打开权限对话框时注入含数字 1 的 teammate 消息，断言对话框仍打开、选项未变、对话结束后消息被处理
- [x] 3.3 斜杠团队命令：`HandleSlashCommand_` default 分支解析 `/<team-name> <prompt>`（GET /api/teams 匹配 active 团队 → POST tasks-loopback；空 prompt 提示用法；无匹配回落未知命令；内置命令优先）；验证：集成测试 `/test-team 任务内容` 在 fake 服务端上产生 tasks-loopback 请求并输出任务 id，`/ghost x` 仍提示未知命令
- [x] 3.4 新增 CLI 集成测试 `cli/__tests__/team-interactive.test.mjs`（fake HTTP team 服务端 + fake gateway + 子进程交互 CLI）：覆盖 teammate-message 排队、对话框防护、斜杠团队命令、`/exit` 触发 leave 与心跳停止；验证：`node --test cli/__tests__/team-interactive.test.mjs` 通过
- [x] 3.5 新增 CLI 端到端测试 `cli/__tests__/team-cli-e2e.test.mjs`：真实服务端（temp home + 自有 CLI + fake gateway）+ WS `team-create` 拉起 lead/member 会话，脚本化模型调用 `TaskCreate`/`TaskUpdate`/`SendMessage`/`SpawnTeammate`，验证 `tasks.json`、`messages.jsonl`、成员会话收到 `<teammate-message>`、任务完成；验证：`node --test cli/__tests__/team-cli-e2e.test.mjs` 通过

## 4. Web：团队入口与管理弹层

- [x] 4.1 新增 `client/src/features/teams/TeamLauncher.tsx`：侧栏「团队」按钮（`aria-label="teams"`）+ portal 弹层；包含创建团队表单（name/workspace 含已有会话工作区建议/lead agent 从 `/api/agents` 选择或输入/members 多选/max_members 可选/必填校验）、active 团队列表（名称、lead、成员）、查看团队（`OpenTeamInPanes`）、更换 leader（成员选择 → `ReassignLead`）、解散（确认 → `DissolveTeam`）、错误展示与空状态；验证：手写组件通过 `tsc --noEmit` 与构建
- [x] 4.2 在 `client/src/modules/sessions/part-1.ts` 的页脚按钮行挂载 `<TeamLauncher mobile={n} />`；验证：`node scripts/build.mjs` 成功，页面出现团队按钮
- [x] 4.3 用 Playwright（系统 Edge headless）验证：点击「团队」打开弹层、必填校验不发 WS、创建团队（经真实服务端 WS）出现于列表并可查看/更换 lead/解散；验证：脚本输出全部断言通过（放入 `tools/e2e/` 或临时脚本并在文档记录）

## 5. 文档与收尾验证

- [x] 5.1 更新 `docs/cli.md`（团队模式环境变量、6 个团队工具、团队系统提示、运行中消息排队、`/<团队名>` 斜杠命令、退出清理）、`docs/protocol.md`（消息与任务更新/删除接口、`<teammate-message>` 注入格式）与 `README.md`（团队协作说明，去掉「CLI 未接入」现状）；验证：文档与实现一致
- [x] 5.2 运行 `node --test server/__tests__/team-messaging.test.mjs cli/__tests__/team.test.mjs cli/__tests__/team-interactive.test.mjs cli/__tests__/team-cli-e2e.test.mjs` 全部通过
- [x] 5.3 运行 `node scripts/test.mjs`（后端/CLI 测试、`tsc --noEmit`、vitest）全部通过，并运行 `openspec validate add-cli-agent-teams --strict` 通过

## Workflow follow-up

- 在分支 `feat/agent-teams-cli` 上提交全部改动；完成后经用户确认再推送分支/开 PR 到 `master`（master 已设置保护：需 PR + 1 个审核批准）并归档 `add-cli-agent-teams` 变更。
