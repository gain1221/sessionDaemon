# Design

## Context

- 动机与范围见 proposal.md；行为契约见 `specs/agent-teams-messaging/spec.md`、`specs/cli-agent-teams/spec.md`、`specs/agent-teams-web/spec.md`。
- 服务端已有 Agent Teams 基础设施：`server/services/team-store.mjs`（`meta.json`/`tasks.json`/`events.log`/`index.json`）、`team-lifecycle.mjs`（建队/拉人/换 lead/解散，PTY 注入 7 个 `SESSIONDAE_TEAM_*` 环境变量）、`team-acl.mjs`（token → team 映射 + per-team 互斥锁）、`team-task-store.mjs`（`CreateTask/ClaimTask/SubmitTask/UpdateHeartbeat/RollbackStale`）、`team-watcher.mjs`、`team-stale-scanner.mjs`、`routes/team-api.mjs`、`ws/team-handlers.mjs`；前端有 `useTeamsStore`、任务面板 `WithTeamIdView` 与团队分屏视图，但缺少创建/管理团队入口。
- 项目自有 CLI（`cli/`）：`config.mjs` 的 `BuildCliConfig_(args,{env})` 聚合配置；`tools/registry.mjs` 的 `BuildToolDefinitions_(skills)` / `ExecuteTool_(name,input,opts)`；`tools/permissions.mjs` 的 `AuthorizeTool_` 有 `Skill`/`StructuredOutput` 自动放行先例；`agent/prompt.mjs` 的 `BuildSystemPrompt_` 构造系统提示（支持 `--system-prompt` 覆盖）；`agent/loop.mjs` 的 `AgentRunner` 负责工具循环与 `RunTurn`；`app/interactive.mjs` 自绘行编辑/OSC 协议/权限对话框（`HandleDialogEvent_`）/运行中输入缓冲 `running_command_buffer`；`app/print.mjs` 为 `-p` 无头模式。服务端为所有 `sessionDae` 后端会话注入 `SESSIONDAE_WEB_PORT` 与 `SESSIONDAE_LOCAL_TOKEN`（`provider.mjs: InjectsessionDaePort_ / InjectLocalToken_`），成员会话额外有 7 个 `SESSIONDAE_TEAM_*`。
- 服务端 `pty-submit.mjs: SubmitToSession_(ctx, sid, text, submission_id)` 提供统一整行提交通道（原子/语义/旧式括号粘贴 + 延迟 Enter），`dispatch-registry.mjs` 的 `Steer`/`SteerOwned` 已用它向子会话注入用户输入；web 客户端在解析 `user_message` 时会过滤含 `<teammate-message` 标签的消息（`shared/part-3.ts` 的 `Helper_776_dE` / `Helper_822_yO`、`gen0-journal-synth.mjs` 同规则）。

## Goals / Non-Goals

**Goals:**
- 打完后端消息与任务字段更新/删除缺口；CLI 自带完整的团队客户端与工具，团队会话开箱即用；前端可在界面内创建/管理团队。
- 非团队会话零行为变化（工具列表、系统提示、输入解析、输出均与现状一致）。
- 鉴权、并发、错误提示与既有团队基础设施风格一致（loopback-only + team token + agent id，角色服务端校验）。

**Non-Goals:**
- 不做跨设备/跨节点团队、不做团队嵌套子团队。
- 不做 Claude Code 的结构化协议消息（`shutdown_request`/`plan_approval_response`）与跨会话 `ListPeers`/UDS 消息。
- 不做前端任务认领/提交 UI（任务执行仍由成员 CLI 完成；现有任务面板保留）。
- 不改变消息投递为独立 WebSocket 事件（复用注入到 PTY 的 `<teammate-message>` 用户消息通道）。

## Decisions

### 1. 队友消息：JSONL 存储 + `<teammate-message>` 注入 PTY

- 新增 `server/services/team-message-store.mjs`：`<team_dir>/messages.jsonl` 每行 `{seq,id,from_agent_id,from_agent_name,to,content,ts}`；沿用 `team-task-store.mjs` 的并发模式（进程内 per-team FIFO Mutex + `proper-lockfile` 锁 `messages.jsonl`，stale 10s），append-only 写入；`ListMessages(team_dir,{after_seq,limit})` 跳过损坏行、按 seq 升序返回。
- 路由 `POST /api/teams/:id/messages`：`IsLoopback` + `RequireTeamToken` + `member_sessions` 成员校验；收件人解析顺序：`"*"` → 除发送者外全部成员；`agent_name`（不区分大小写）→ `agent_id` → `"lead"` 别名 → 400 `unknown_recipient`；自己 → 400 `cannot_message_self`；内容 trim 后非空且 ≤ 32 KiB（超长 400 `content_too_long`）；无收件人 400 `no_recipients`。先 append 持久化 + `events.log` 追加 `team_message`，再逐个投递：
  - 注入文本（以标签开头，便于 CLI 识别）：
    ```
    <teammate-message teammate_id="<from_agent_id>" from="<from_name>" role="<lead|member>" team="<team_name>" message_id="<id>">
    <content>
    </teammate-message>
    ```
  - 属性值 XML 转义（`& < > "`）；正文中的字面量 `</teammate-message>` 替换为 `&lt;/teammate-message&gt;` 防逃逸。
  - 投递：目标 `member.session_id` 存在且 `ctx.pty_manager.IsAlive` 时调用 `SubmitToSession_(ctx, sid, text, undefined)`；失败/离线记入 `failed[]`（`session_not_alive`/`not_delivered:<reason>`），不影响其他目标；全部失败仍 200（消息已持久化并可由 `GET messages` 补读）。
  - 响应 `{ok:true, message_id, seq, delivered:[{agent_id, agent_name, session_id}], failed:[{agent_id, agent_name, reason}]}`。
- `GET /api/teams/:id/messages`：loopback-only + team token；`after`（默认 0）、`limit`（默认 50，上限 200）→ `{ok:true, messages, next_seq}`。
- 备选：新增独立 WS 广播 `team-message` 给浏览器——客户端已会把 `<teammate-message>` 用户消息过滤掉，注入后目标 CLI 正常产出 OSC `user_message` 事件即可，无需新协议类型，否决；备选：文件轮询收件箱——延迟高且需要 CLI 并发读文件，否决。

### 2. 任务字段更新与删除：复用 `WithLock` 与审计事件

- `team-task-store.mjs` 增加 `UpdateTask(team_dir, task_id, patch)`（在 `WithLock` 内读-改-写，校验成功才 `AtomicWriteTasks_Unlocked` 并追加 `task_updated` 事件）与 `DeleteTask(team_dir, task_id)`（存在其他任务依赖时返回 `has_dependents`，否则移除并追加 `task_deleted`）。
- 校验：`title`/`subject` 非空字符串；`assigned_to` 为 null 或成员 agent_id（路由层校验成员）；`dependencies` 为任务 id 数组，去重、不含自身、全部存在、无环（DFS 三色检测）；状态字段不在此接口修改（`use_claim_or_submit`）。
- 路由 `POST /api/teams/:id/tasks/:tid/update`、`POST /api/teams/:id/tasks/:tid/delete`：loopback + token + 调用者必须是 `meta.lead_agent_id`（否则 403 `not_lead`）；更新成功返回 `{ok:true, task}`；删除成功立即 `Broadcast(MakeTeamTaskRemovedMessage(team_id, tid))`（watcher 若再触发由快照去重）。

### 3. CLI 团队模块 `cli/src/team/`

- `env.mjs: GetTeamConfig_(env)`：7 个变量全有且合法才返回对象；全无返回 `{config:null, warning:""}`；部分/非法返回 `{config:null, warning:"..."}`（写到 stderr 一次）。`role` 必须 `lead|member`，`web_port` 为 1–65535 整数，`team_token` 非空（不强制 64 hex 以兼容测试）。
- `client.mjs: CreateTeamClient_({web_port, team_token, agent_id, local_token, fetch_impl})`：`http://127.0.0.1:${web_port}`；头：`Content-Type: application/json` + `X-SessionDae-Team-Token` + `X-SessionDae-Agent-Id` + 存在时的 `x-sessiondae-local-token`；方法：`GetTeam/ListTeams/ListTasks/CreateTask/UpdateTask/DeleteTask/ClaimTask/SubmitTask/Heartbeat/SpawnTeammate/SendMessage/ListMessages/Leave/ReRegister`；解析 JSON，非 2xx 抛 `Error(message)`（取 body.error 并映射中文说明，如 `not_lead` → 「只有 lead 可以执行该操作（not_lead）」），网络错误抛可读原因。
- `state.mjs: CreateTeamRuntime_(config, {client})`：保存 `info`（team_id/team_name/workspace/agent_name/role/lead_agent_id/lead_agent_name/members[{agent_id,agent_name,session_id,role}]）、`current_task_id`、心跳定时器（默认 60s，`SESSIONDAE_TEAM_HEARTBEAT_MS` 可覆盖，`unref`）；方法 `Prepare_()`（GET team meta → 定位自身 → re-register → 填充 info；失败返回 `{ok:false, warning}`）、`Claim_(task_id)`（若已持有其他任务先 `/leave {current_task_id}` 释放 → `/claim` → 记当前任务并启动心跳）、`Submit_(task_id, payload)`（`/submit` → 成功后停心跳并清当前任务）、`ClearTask_()`、`RefreshMeta_()`（spawn 后刷新成员名单）、`Dispose_()`（停心跳 + `/leave {current_task_id}`，幂等）。
- `tools.mjs`：`TEAM_TOOL_NAMES`、`TEAM_TOOL_DEFINITIONS`（对标 Claude Code 工具名/参数：`TaskCreate{subject,description,activeForm?,metadata?}`、`TaskList{}`、`TaskGet{taskId}`、`TaskUpdate{taskId,subject?,description?,status?,addBlockedBy?,addBlocks?,owner?,metadata?}`、`SendMessage{to,summary?,message}`、`SpawnTeammate{agent_name,agent_id?}`）与 `ExecuteTeamTool_(name, args, {team})`（返回文本；错误抛出由 loop 统一包成 `<tool_use_error>`）。
  - `TaskUpdate` 映射：`status==="in_progress"` → `team.Claim_`；`completed|failed` → `team.Submit_`（`result_summary` 取 `input.result_summary ?? input.summary ?? null`，`artifact_paths` 透传数组）；`deleted` → `DeleteTask`；`pending` → 抛错「不支持重置为 pending」；`subject/description` → `UpdateTask`（title=subject）；`owner` → 成员名/agent_id 解析为 `assigned_to`（空串/null 取消指派）；`addBlockedBy` → 读取当前任务合并 dependencies 后 `UpdateTask`；`addBlocks` → 对每个目标任务追加当前 taskId 到其 dependencies（逐个 GET 当前列表并 update）。若同时含状态与字段，先做字段更新再执行状态动作。
  - `SendMessage` 结果文本：`已发送给 <names>；投递失败：name(reason)...`；`SpawnTeammate` 成功后 `team.RefreshMeta_()`。
- `prompt.mjs: BuildTeamPrompt_(team)`：生成「# Agent Teams 协作」段（团队名/team_id/workspace、自身 agent_name 与角色、成员表格、沟通必须用 SendMessage、任务流程与 lead 权限、收到 `<teammate-message>` 的处理方式）。
- `session.mjs: PrepareTeamSession_(config, {logger, stderr})`：`config.team` 无效/缺失返回 null；创建 client/runtime 并 `await Prepare_()`；失败时输出告警并返回 `{available:false, warning}`（不注册工具）；成功把 `team.info` 挂到 `config.team_info` 并返回 runtime。

### 4. CLI 接入点

- `config.mjs`：`BuildCliConfig_` 读取 `GetTeamConfig_(env)`，设置 `config.team`（或 null）与 `config.team_warning`；不改变其它字段。
- `agent/prompt.mjs`：`BuildSystemPrompt_(config, { shell_info, tools, extra })` 在 `--system-prompt` 覆盖路径与正常路径末尾都追加 `extra.team_prompt`（或 `config.team_prompt`）；非团队无该字段 → 输出与现状逐字一致。
- `tools/registry.mjs`：`BuildToolDefinitions_(skills = [], { team_enabled = false } = {})`：团队模式追加 `TEAM_TOOL_DEFINITIONS`（放在 `--tools` 白名单过滤之前，因而白名单/黑名单/agent 过滤自然生效）；`ExecuteTool_` 在 `opts.team` 存在且 `name` 属于 `TEAM_TOOL_NAMES` 时先走 `ExecuteTeamTool_`，否则维持原 switch。
- `tools/permissions.mjs`：`AuthorizeTool_` 在 `Skill`/`StructuredOutput` 自动放行处加入全部 `TEAM_TOOL_NAMES`（deny 规则仍优先、bypass 不变）。
- `agent/loop.mjs`：`AgentRunner` 构造时 `team_enabled = config.team_runtime?.available !== false && !!config.team_info`；工具列表与系统提示相应带上团队内容；`ExecuteTool_` 调用 opts 增加 `team: this.config.team_runtime`；`this.config.team_prompt` 由入口设置。
- `app/print.mjs`：创建 runner 前 `await PrepareTeamSession_(config)`；设置 `config.team_prompt`；`try/finally` 最后 `await runtime?.Dispose_()`。
- `app/interactive.mjs`：
  - 启动时 `await PrepareTeamSession_(config)`；`config.team_prompt` 传入 runner；`Cleanup_()` 中调用 `team_runtime?.Dispose_()`（fire-and-forget 且保留 promise 以便退出前 flush 一次；`process.exit` 前 `await Promise.race([dispose, timeout])` 可选，具体：`/exit`、Ctrl-D、SIGINT/SIGTERM 调用 `void team_runtime?.Dispose_()`）。
  - 队列：`pending_user_messages = []`；`HandleRunningEvent_` 的 submit 分支：已知 `/effort`、`/compact` 指令保持原处理，其余非空文本 `push` 队列；`FinishTurn_` 末尾（以及错误恢复的 `error_idle_timer` 回调里）调用 `DrainQueuedInput_()`：若 `!running && !active_dialog && !exited` 且队列非空，弹出首条，`/` 开头走 `HandleSlashCommand_`（收集输出），否则 `StartTurn_(text, text)`。
  - 对话框防误触：`HandleDialogEvent_` 中 `ev.type === "text"` 时若文本包含 `<teammate-message`（或已缓冲则追加），将其记入 `dialog_teammate_buffer` 并直接返回，不扫描数字键；`ev.type === "submit"` 时若缓冲非空，则把缓冲文本 push 到 `pending_user_messages`、清空缓冲并返回（不确认也不取消对话框）。
  - 斜杠团队命令：`HandleSlashCommand_` 的 `default` 分支先尝试 `TryRouteTeamSlashCommand_(cmd, rest)`：使用 `SESSIONDAE_WEB_PORT` + 可选 `SESSIONDAE_LOCAL_TOKEN` 请求 `GET /api/teams`，查找 `status==="active" && name === cmd.slice(1)` 的团队；未找到返回 false 走原未知命令；找到且 rest 为空输出用法；否则 `POST /api/teams/:id/tasks-loopback {prompt: rest}` 并把结果写入 `emit` 系统输出块。
- 消息队列边界：仅在交互模式启用（`-p` 无头模式下服务端不会给 `-p` 团队会话投递消息，保持简单）；`running_command_buffer` 渲染逻辑不变。

### 5. Web 前端：手写 `TeamLauncher.tsx`

- 采用与 `LocalConfigLauncher.tsx` 相同的模式：手写 TSX（`features/teams/TeamLauncher.tsx`）+ `ReactDOM.createPortal` 弹层 + 复用 `sessionDae-btn` 类与 CSS 变量；导出 `TeamLauncher({ mobile })`，在 `client/src/modules/sessions/part-1.ts` 的 `command_utils` 行（提交反馈 / 本地配置旁）挂载。按钮为「团队」（`aria-label="teams"`），与现有页脚按钮同高、`flex:1`。
- 数据：打开弹层时 `useTeamsStore.getState().FetchTeams()` 与 `GET /api/agents` 拉取 agent 列表、从 `useSessionStore` 收集已有 workspace 作为 datalist 建议；订阅 `useTeamsStore` 状态实时渲染 active 团队列表（WS 已经维护）。
- 创建表单：name / workspace / lead_agent（select 或输入）/ members（checkbox 多选）/ max_members（number，可选）。前端校验必填并显示行内错误；`CreateTeam({name, workspace, lead_agent, members, max_members})` 通过 WS 发送；创建成功关闭表单（收到 `team-created`）；服务端 `error` 由全局 `error` 消息处理显示 toast，弹层保持打开。
- 团队列表项：名称、lead、成员列表；操作按钮：查看（`OpenTeamInPanes(id)` → 进入团队分屏与 `Viewing team:` 顶栏）、更换 Lead（展开成员 select + 确认 → `ReassignLead(id, agent_id)`，捕获错误显示在项内）、解散（二次确认 → `DissolveTeam(id)`，捕获错误显示在项内，注意 `DissolveTeam` 是 store action，可能抛错）。空状态显示提示文案。
- 样式跟随 `LocalConfigPanel.tsx` 的令牌写法（`--surface/--bg/--line/--ink/--soft/--sessionDae-overlay-rgb`），不新增全局样式文件。

### 6. 测试策略

- 服务端：`server/__tests__/team-messaging.test.mjs` 用临时 `teams_root` + 真实 `TeamStore/TeamLifecycle`（注入 stub `spawn_session_pty` 与假 `pty_manager`）或直接调用 handler（仿 `feedback-api.test.mjs` 的 router 捕获 + `MakeFakeRes_/MakeJsonReq_`）覆盖消息发送/广播/lead 别名/自己/未知/非成员/失败目标/转义/查询分页/损坏行，以及任务 update/delete 权限与依赖校验。
- CLI：`cli/__tests__/team.test.mjs` 覆盖 `GetTeamConfig_`、TeamClient（fake fetch 校验路径/头/错误映射）、工具执行（fake team runtime 或本地假 HTTP 服务驱动真实 client）、prompt 注入、权限自动放行、非团队零变化；`cli/__tests__/team-interactive.test.mjs` 用子进程 + fake gateway 驱动 `-p` 模式团队工具调用（创建/认领/提交/发消息）以及交互模式消息排队/对话框防护/斜杠命令（用 temp HTTP 服务替代真实服务器）。
- 集成：真实服务端（temp home + 临时 data dir + `SESSIONDAE_CLI_PATH` 指向项目自有 CLI + fake gateway）通过 WS `team-create` 拉起 lead/member 会话，gateway 脚本化 lead 调用 `TaskCreate`、`SpawnTeammate`、`SendMessage`，验证 `tasks.json` / `messages.jsonl` / 成员收到 `<teammate-message>`；或通过 CLI 子进程配合真实团队服务端。
- 前端：`node scripts/build.mjs` + `tsc --noEmit` + 现有 vitest；Playwright 手工/脚本验证 TeamLauncher 弹层（打开、必填校验、创建团队成功、更换 lead/解散按钮存在）。

## Risks / Trade-offs

- [消息注入时目标会话处于启动窗口或权限对话框] → 启动窗口由 `SubmitToSession_` 的 startup gate 等待；对话框由 CLI 缓冲 teammate 文本并延后处理；`-p` 会话不接收消息。
- [运行中队列改变既有输入语义（以前运行中普通文本被忽略）] → 符合 Claude Code 的排队输入行为；仅在运行中「整行提交」时入队，已知 `/effort`、`/compact` 指令保持原语义；非团队会话无消息注入，只有用户主动在运行中打字才触发排队（新测试覆盖）。
- [消息投递失败没有重试] → 消息已落盘且 `GET messages` 可补读，发送方在 `failed[]` 中看到失败原因；后续可加补投。
- [TaskUpdate 同时改多个字段的部分失败] → 字段更新与状态变更分开调用，错误逐条返回；先更新字段后执行 claim/submit，失败时后续不动。
- [前端修改混淆模块 `sessions/part-1.ts`] → 仅添加一行 import 与一个 JSX 组件挂载（同 LocalConfigFooterButton 先例），不影响其它逻辑；构建 + e2e 验证。
- [依赖环检测复杂度] → 任务数量小（单团队通常 < 数百），O(V+E) DFS 足够。

## Migration Plan

- 纯增量特性：既有团队 meta/tasks 文件格式不变（`messages.jsonl` 为新文件，缺失即空）；旧会话（无团队 env）行为不变。
- 回滚：移除 3 个新路由/`team-message-store.mjs`、CLI `team/` 模块与相关接入、前端 TeamLauncher 挂载即可；已产生的 `messages.jsonl` 留在 team 目录中无害。
- 文档：更新 `docs/cli.md`（团队模式与工具）、`docs/protocol.md`（新接口与 `<teammate-message>` 注入格式）、`README.md`（团队协作可用于自有 CLI）。
