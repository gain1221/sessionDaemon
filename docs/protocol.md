# 协议说明（HTTP / WebSocket / OSC）

> 消息类型常量的单一事实源是 `server/protocol.mjs` 的 `MSG`（97 项）；前端 `client/src/protocol/messages.ts` 与其逐项一致。手写类型见 `client/src/protocol/types.ts`。

## 1. HTTP 路由（`routes/*.mjs` 注册）

### 公开（登录门前可达，`login-gate.mjs` PUBLIC_API_PATHS_）
| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 存活检查（匿名仅 `{ok}`；已认证含 `scanner_disabled`；`?instance=1` 带实例 id） |
| GET | `/api/instance` | 实例身份（os_user / hostname / machine_id_prefix / version） |
| GET | `/api/auth/status` | 登录/配置状态（本地模式字段见下） |
| POST | `/api/auth/device/start` · `/api/auth/device/complete` | relay 设备码登录（relay 模式） |
| POST | `/api/auth/feishu/code` | 飞书授权码转发（relay 模式） |
| POST | `/api/auth/key/verify` | 业务 key 登录（仅 loopback；relay 模式） |

### 需认证（本地模式 loopback 直接通过；远程需 cookie）
| 域 | 代表路由 |
|---|---|
| 认证 | `POST /api/auth/local/login`（本地配置重新读取并应用）、`POST /api/config/import`、`POST /api/config/save`、`POST /api/auth/logout`、`GET /api/auth/status` |
| 会话/模型 | `GET /api/sessions`、`GET /api/providers`、`GET /api/relay/canon/models`、`GET/POST /api/model-settings`（设置页模型选择，自有简单格式）；兼容旧路径 `POST /api/subagent-models`、`GET/POST /api/codex-model` |
| 工作区/文件 | `GET /api/workspace-files`、`/api/workspace-files/chunk`、`GET /api/browse-dir`、`GET /api/browse-history`、`POST /api/local-document`、`POST /api/side-document`、附件上传 `POST /api/upload/chunk`、`GET /api/upload/status`、`/api/attachments*` |
| 智能体/团队 | `GET /api/agents`、`/api/agent-detail`、`/api/agent-file`、`POST /api/agents/refresh`、`GET /api/teams*`、`POST /api/teams/:id/*` |
| 派发/目标 | `POST /api/dispatch/goal`、`/api/dispatch/reply`、`/api/dispatch/spawn`、`/api/dispatch/status`、`/api/dispatch/steer` |
| 长任务 | `GET/POST /api/long-tasks`、`/api/long-tasks/:id*`（取消/交付/裁决/报告） |
| 智能伙伴 | `/api/standby`、`/api/standby/:agent/*`（memory / schedules / requests / approvals / notices / _wake） |
| 其他 | `/api/import/sessions`、`/api/feedback/*`、`/api/pet-shell*`、`/api/assistant-setting`、`/api/ui-prefs`、`/api/auto-update/status`、`/api/node-list`、`POST /api/node-rename`、`/api/restart`（loopback only）、`/api/busy` |
| 跨节点代理 | `/node/:machineId/api/*path`、`/node/:machineId/mock/*path`（自带门控，见 `routes/node-api.mjs`） |

### `/api/auth/status` 本地模式响应（增量字段）
```json
{
  "authed": true, "logged_in": true, "provider": "local", "mode": "local", "auth_mode": "local",
  "local_base_url": "https://api.deepseek.com/anthropic",
  "config_path": "C:\\Users\\you\\.sessiondae\\.sedae-config.yaml",
  "config_ok": true, "config_error": null,
  "config_source": "manual", "config_model": "deepseek-v4-flash",
  "import_sources": { "claude": { "available": true, "path": "…" }, "codex": { "available": false, "path": "…" } },
  "key_alias": "sk-7…c14c", "models_count": 3,
  "claimed": false, "instance": { "os_user": "…", "hostname": "…", "machine_id_prefix": null, "version": "…" }
}
```
配置缺失/无效时：`authed:true, logged_in:false, config_ok:false, config_error: "LOCAL_CONFIG_MISSING" | "LOCAL_CONFIG_INVALID" | "LOCAL_CONFIG_MISSING_BASE_URL"`。
`/api/relay/canon/models` 本地模式返回 `source: "local"`（网关）或 `"local-config"`（配置字段合成回退）；401/403 返回 `LOCAL_TOKEN_INVALID` 并附带 `models` 回退列表。

### 设置页模型选择（`/api/model-settings`，自有简单格式）
```json
{
  "version": 1,
  "claude": {
    "main_model": "deepseek-v4-flash",
    "models": { "opus": "deepseek-v4-pro[1M]", "sonnet": "", "haiku": "" },
    "efforts": { "deepseek-v4-flash": "high" }
  },
  "codex": { "model": "deepseek-v4-pro[1M]" }
}
```
- `GET /api/model-settings` → `{ ok, settings, exists, valid, error, path }`
- `POST /api/model-settings` → 提交 `{ claude, codex }` 中的任意部分；校验后原子写入 `<data_dir>/model-settings.json`（`SESSIONDAE_MODEL_SETTINGS` 可覆盖），**不读写** `~/.claude/settings.json` 与 `~/.codex/config.toml`。
- 旧路径 `/api/subagent-models` 与 `/api/codex-model` 仅作为兼容适配，落到同一份 `model-settings.json`。

### Agent Teams 接口（`routes/team-api.mjs`）

团队数据位于 `<effective_home>/.claude/teams/<team_id>/`：`meta.json`、`tasks.json`、`messages.jsonl`、`events.log`、`artifacts/`，索引 `index.json`。团队环境变量通过 `team-spawner.mjs` 注入成员 PTY（7 个 `SESSIONDAE_TEAM_*`，见 docs/cli.md §5）。

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/teams` | 需认证 | 团队列表（去除 `team_token`） |
| GET | `/api/teams/:id` | 需认证 | 团队详情（含 `team_token`，单用户信任模型） |
| GET | `/api/teams/:id/tasks` | 需认证 | 任务列表 `{ ok, team_id, tasks }` |
| POST | `/api/teams/:id/dissolve` | 需认证 | 解散团队（标记 dissolved、杀成员 PTY、停 watcher、吊销 ACL） |
| POST | `/api/teams/:id/reassign-lead` | `X-SessionDae-Team-Token`（仅该 team） | `{ new_lead_agent_id }` 更换 lead（同步更新 `lead_agent_name`） |
| GET | `/api/teams/:id/messages?after=<seq>&limit=<n>` | loopback + team token | 增量查询队友消息（`after` 默认 0，`limit` 默认 50、上限 200）→ `{ ok, messages, next_seq }` |
| POST | `/api/teams/:id/messages` | loopback + team token + `X-SessionDae-Agent-Id`（成员） | 发送队友消息（见下） |
| POST | `/api/teams/:id/tasks` | loopback + team token + agent id（lead） | 创建任务 `{ title, description, assigned_to?, dependencies? }` |
| POST | `/api/teams/:id/tasks/:tid/claim` | loopback + team token + agent id | 认领 pending 任务（置 `in_progress`、`assigned_to=caller`、记录 `claimed_at`/`last_heartbeat`） |
| POST | `/api/teams/:id/tasks/:tid/submit` | loopback + team token + agent id（assignee） | 提交结果 `{ status: "completed"\|"failed", result_summary?, artifact_paths? }` |
| POST | `/api/teams/:id/tasks/:tid/heartbeat` | loopback + team token + agent id | 刷新心跳（不匹配时 200 `{ok:false}`，不报错） |
| POST | `/api/teams/:id/tasks/:tid/update` | loopback + team token + agent id（lead） | 更新任务字段（见下） |
| POST | `/api/teams/:id/tasks/:tid/delete` | loopback + team token + agent id（lead） | 删除任务（存在依赖者时 400 `has_dependents`；成功广播 `team-task-removed`） |
| POST | `/api/teams/:id/spawn` | loopback + team token + agent id（lead） | 添加队友 `{ agent_id, agent_name }`（新会话使用同团队 env） |
| POST | `/api/teams/:id/leave` | loopback + team token + agent id | `{ current_task_id? }` 释放调用者持有的任务（`RollbackStale` 回到 pending） |
| POST | `/api/teams/:id/re-register` | loopback + team token + agent id | 校正成员 `session_id`（CLI 启动时上报） |
| POST | `/api/teams/:id/tasks-loopback` | loopback（无需 team token） | `/<团队名> <prompt>` 斜杠命令通道：`{ prompt }`（非空、≤8 KiB）创建 `created_by:"slash"` 的任务 → `{ ok, task_id }` |

**队友消息 `POST /api/teams/:id/messages`**：请求体 `{ to, message, summary? }`。`to` 支持成员名（不区分大小写）、`agent_id`、`"lead"` 别名（lead_agent_id）或 `"*"`（除发送者外全部成员）；空内容 → 400 `content_required`；UTF-8 字节 > 32 KiB → 400 `content_too_long`；未知收件人 → 400 `unknown_recipient`；给自己 → 400 `cannot_message_self`；无其他成员广播 → 400 `no_recipients`；非团队成员 → 403 `not_member`。服务端先把记录追加到 `<team_dir>/messages.jsonl`（`{ seq, id, from_agent_id, from_agent_name, to, content, ts }`，`to` 为解析后的成员名或 `*`）并写 `events.log` 的 `team_message` 审计，再逐个投递：目标会话存活时调用 `SubmitToSession_` 把下面格式的文本注入目标 PTY，否则记入 `failed`（`session_not_alive` / `not_delivered`）；部分失败不影响其他目标，全部失败仍返回 200（消息已持久化可补读）。响应：
```json
{ "ok": true, "message_id": "…", "seq": 1,
  "delivered": [{ "agent_id": "…", "agent_name": "worker-a", "session_id": "…" }],
  "failed": [{ "agent_id": "…", "agent_name": "worker-b", "reason": "session_not_alive" }] }
```
注入文本格式（以标签开头，便于 CLI 识别与 Web 端过滤用户气泡）：
```text
<teammate-message teammate_id="<from_agent_id>" from="<from_name>" role="lead|member" team="<team_name>" message_id="<id>">
<content>
</teammate-message>
```
属性值做 XML 转义（`& < > "`）；正文中字面量 `</teammate-message>`（不区分大小写）替换为 `&lt;/teammate-message&gt;` 防止逃逸。Web 客户端不渲染含 `<teammate-message` 的 `user_message` 气泡；CLI 将其作为用户消息处理并可用 `SendMessage` 回复 `from`。

**任务更新 `POST /api/teams/:id/tasks/:tid/update`**：请求体可含 `title`/`subject`（非空字符串，写入 `title`）、`description`（字符串）、`assigned_to`（成员 agent_id、`null` 或空串取消指派；非成员 → 400 `assigned_to_not_member`）、`dependencies`（任务 id 字符串数组：去重、不能包含自身 `dep_self`、必须存在 `dependency_not_found`、无环 `dependency_cycle`）；携带 `status` → 400 `use_claim_or_submit`（状态变更只能走 claim/submit）；没有任何可更新字段 → 400 `no_fields_to_update`；仅 `meta.lead_agent_id` 可调用（否则 403 `not_lead`），调用者必须在成员列表（否则 403 `not_member`）；无变化不写盘。响应 `{ ok: true, task, changed: ["assigned_to", …] }`，写 `events.log` 的 `task_updated` 审计。**删除**无请求体字段，成功 `{ ok: true }` 并写 `task_deleted` 审计 + 广播 `team-task-removed`。loopback-only 接口对非 loopback 请求一律返回 404。

## 2. WebSocket 消息

- 连接：`ws://127.0.0.1:<port>/ws`（本地模式 loopback 直接通过；relay 模式/远程需 cookie 或 `x-sessiondae-local-token` 头）；跨节点查看：`/node/<machineId>/ws`。
- 单帧 ≤ 256KB；30s ping/pong 心跳；按 `client-interests` 过滤非关注会话的广播。

### 客户端 → 服务端（C→S）
| 类型（`MSG` 键） | 关键字段 | 说明 |
|---|---|---|
| `input-submit` | `session_id`, `text`, `submission_id?` | 整行提交（服务端按粘贴阈值拆分、延迟 Enter、回显校验与失败回填） |
| `input` | `session_id?`, `data` | 原始按键透传 |
| `interrupt` | `session_id`, `intent_id?`, `run_owner?`, `run_id?`, `key?: esc\|ctrl_c\|button` | 中断当前轮（run-control 或 Ctrl-C） |
| `resize` | `session_id?`, `cols`, `rows` | 调整 PTY 尺寸（SIGWINCH 限频） |
| `feature` | `session_id`, `features` | 切换模型/思考/effort/权限等 |
| `dialog-respond` | `session_id`, `request_id`, `response` | 回答 `tui_dialog`（select / select-multi / form / abort） |
| `session-create` | `name?`, `workspace?`, `features?`, `side_*?` | 新建会话（含btw扩展） |
| `session-stop` / `session-delete` / `session-rename` / `session-activate` / `session-switch` / `session-restore` | `session_id` / `name` | 会话生命周期 |
| `ui-prefs-update` | `patch` | UI 偏好（主题、侧栏…） |
| `client-interests` | `sessions: string[]` | 声明当前查看的会话集合（≤64） |
| `team-create` | `name`, `workspace`, `lead_agent`, `members: string[]`, `max_members?` | 创建团队并经 `team-spawner` 拉起 lead/member 会话；成功广播 `team-created`，失败回 `error`（`original_type: "team-create"`） |
| `team-dissolve` / `team-list` / `team-tasks-list` / `team-task-create` / `team-reassign-lead` | `team_id`, `title?`, `new_lead_agent_id?` … | 团队管理/查询（`ws/team-handlers.mjs`） |
| `input-focus` / `agent-reconcile-request` / `shell-output-request` / `shell-kill` / `history-request` / `wheel-debug-event` / `update-*` | 见对应处理器 | 其他能力 |

### 服务端 → 客户端（S→C）
| 类型 | 关键字段 | 说明 |
|---|---|---|
| `server-hello` | `version`, `hostname`, `cli_backend_caps`, `build_id`, `workspace_files`, `side_sessions`, `local_open` … | 连接后的首帧 |
| `session-list` | `sessions[]` | 全量会话列表 |
| `session-status-snapshot` | 每会话 `status/bg/agents/...` | 重连后的权威状态 |
| `ui-prefs-snapshot` / `ui-prefs-changed` | `prefs` | UI 偏好 |
| `provider-list` | `providers: [{id,name}]` | 供应商列表变化（模型需另拉 `/api/relay/canon/models`） |
| `structured-event` | `session_id`, `events[]` | 结构化事件批次（见 §3） |
| `data` | `session_id`, `data`, … | 原始 PTY 输出批次（16ms） |
| `status` | `session_id`, `status`, `context_tokens`, `context_limit`, `cost_usd`, `bg`, `agents`, `pending_dialog`, … | 状态/Tab 统计节流广播 |
| `session-created` / `session-updated` / `session-renamed` / `session-ended` / `session-deleted` / `session-respawned` / `session-superseded` / `session-snapshot` | 对应会话记录 | 会话事件与快照 |
| `dialog-state` | `session_id`, `pending` | 跨会话的等待回答指示 |
| `interrupt-ack` | `session_id`, `intent_id`, `result` | 中断结果（仅请求方） |
| `error` | `code`, `message`, `session_id?`, `original_type?`, … | 错误提示（`team-create` 等处理器失败时带 `original_type`；前端经全局 toast + `window` 事件 `sessionDae-ws-error` 展示） |
| `team-created` / `team-dissolved` / `team-list-snapshot` / `team-member-added` / `team-lead-changed` / `team-tasks-snapshot` / `team-task-updated` / `team-task-removed` / `team-meta-changed` | `team`, `team_id`, `member`, `task`, `tasks`, `meta` … | Agent Teams 实时广播（前端 `useTeamsStore` 维护团队列表、成员、lead 与任务；`team-watcher` 节流 200ms 广播 `tasks.json` 变化，任务删除/lead 变更即时广播） |
| **`local-config-changed`** | `ok`, `base_url`, `key_alias`, `source`, `models_source`, `config_error`, `changed_at` | **本地模式增量**：自有 `.sedae-config.yaml` 热更新成功后的广播；前端刷新本地配置面板/门状态/模型列表 |
| `update-*` / `dispatch-event` / `feature-update` / `input-wake` / `input-ack` / `attachment-update` / `shells-state` / `shell-output` / `shell-kill-ack` / `agent-reconcile-reply` / `history-reply` / `agents-changed` / `standby-changed` / `standby-open` / `node-input` / `node-event-publish` / `canon-sync-progress` / `auto-update-scanner-disabled` | — | 功能域消息 |

## 3. 终端与结构化协议（CLI ⇄ 服务端）

CLI 在 PTY 标准输出中输出带协议信息的 OSC 序列：

| 序列 | 格式 | 解析模块 | 用途 |
|---|---|---|---|
| OSC 9998 | `\x1b]9998;status=idle\|running\|error;bg=0;agents=0;process_nonce=<hex>;run_rev=<n>;turn=<id>;submission_ids=<base64(JSON[])>;cli_pid=<pid>;semantic_submit=0;semantic_interrupt=0;atomic_submit=0\x07` | `pty-parser-helpers.mjs`、`run-registry.mjs` | 运行状态与 run 身份（中断/提交确认） |
| OSC 9999 | `\x1b]9999;limit=200000;used=…;cost=…;cr=…;cc=…;it=…;ot=…\x07` | `pty-parser-helpers.mjs` | 上下文与 token 用量 |
| OSC 9997 | `\x1b]9997;<base64(JSON 事件或分片信封)>\x07` | `osc-structured-stream-parser.mjs`、`structured-tap.mjs` | 结构化事件流（气泡 UI） |

**OSC 9997 事件**（15 种合法 `type`）：`user_message`、`assistant_message`（`message_id` + `status: "streaming"|"complete"`，`content:{text,thinking}`）、`tool_call`（`content:{tool_use_id,tool_name,tool_args}`）、`tool_result`（`content:{tool_use_id,tool_result}`）、`tui_dialog`（`content:{status:"open"|"closed", request_id, kind, title, body, options[], multi_select, question_index}`）、`status_change`、`task_started/progress/notification/end`、`todo_update`、`queue_state`、`param_change`、`error`、`system`。分片信封：`{id, seq, total, payload_part}`（total ≤ 1024；2s 静默超时 + 30s 组寿命 + 迟到分片复活）。服务端 `structured-wire-encoder.mjs` 补齐 `id/session_id/turn/time/seq/metadata.source="claude_cli"`。

**客户端折叠规则**（`modules/composer/part-1.ts` 的 `Helper_182_Co` 等）：同一 `message_id` 的 streaming 分片按 `content.text` 拼接，`complete` 帧闭合并以终态为准；`tui_dialog` 以 `request_id` 匹配问答（`dialog-respond` → 服务端 `dialog-response.mjs` 翻译为按键序列写入 PTY；≤9 选项直接发数字键）。

**提交传输**（`pty-submit.mjs`）：优先原子提交帧（`<<FCW2;seq;len;crc;submission_id>>` payload，v2 用 US `\x1f` 前缀避免 ConPTY 吞括号粘贴；v1 兼容），否则语义提交（OSC 9996），再次为旧式粘贴 + 延迟 Enter。内置桥接 CLI 不声明这些能力 → 走旧式路径，发送 `user_message` 回显文本。

## 4. 本地配置读取规则（`services/local-config.mjs`）

- 文件：`~/.sessiondae/.sedae-config.yaml`（YAML；`SESSIONDAE_CONFIG` 可覆盖；设置 `SESSIONDAE_WEB_DATA_DIR` 时默认在 `<data_dir>/.sedae-config.yaml`；旧 `<app_root>/config.json` 启动时自动迁移），字段 `version / source / base_url / api_key / model? / models?`；读取兼容 JSON 内容；不再自动读取 `~/.claude/settings.json`。
- 导入源（仅用户点击「读取 Claude 配置 / 读取 Codex 配置」时只读一次）：`~/.claude/settings.json`（`SESSIONDAE_CLAUDE_SETTINGS` 可覆盖）与 `~/.codex/config.toml` + `auth.json`（`SESSIONDAE_CODEX_HOME` / `CODEX_HOME` 可覆盖），结果写入自有 `.sedae-config.yaml`（若 `SESSIONDAE_CONFIG` 指向 `.json` 则写 JSON；读取始终兼容两者），原文件不改。
- `base_url`（必填，http/https，去尾斜杠）；`api_key` → 快照的 `token/auth_token/api_key`；请求头按「有哪个发哪个」：`Authorization: Bearer <token>`、`x-api-key: <api_key>`。
- 模型字段：`model` 映射 `ANTHROPIC_MODEL`；`models` 列表（字符串或 `{id}`）与 `model` 合成去重模型列表（display_name 去 `[1M]` 后缀，`provider: "local"`）。
- 投影到 `process.env` 的受管键：`ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN`、`ANTHROPIC_API_KEY`、`ANTHROPIC_MODEL(_NAME)`、各 `ANTHROPIC_DEFAULT_*_MODEL(_NAME)`；配置中消失的受管键会被删除，无关 env 不动。
- 热更新：chokidar 监听配置文件所在目录（按文件名过滤，覆盖原子替换 rename），`awaitWriteFinish` + 150ms 防抖；无效 JSON 忽略并 500ms 后重试一次；成功后依次 `ApplyEnv` → 刷新 provider/模型 → `SaveModelsCache` → 广播 `provider-list` + `local-config-changed`。
- 错误码：`LOCAL_CONFIG_MISSING`（不存在/不可读）、`LOCAL_CONFIG_INVALID`（非法 JSON/非对象/非法 URL）、`LOCAL_CONFIG_MISSING_BASE_URL`（缺网关地址）。
- 设置页「模型」使用独立的自有简单配置 `<data_dir>/model-settings.json`（见上文 `/api/model-settings`），不写入也不读取 Claude/Codex 配置格式。
