# 架构总览

sessionDae（全称 session-daemon）是「多会话 AI 编程 Agent」的本地 Web 控制台：服务端为每个会话拉起一个真实 PTY 运行 CLI（默认使用项目自有 CLI `cli/`；也可用 `SESSIONDAE_CLI_PATH` 指定其他兼容 CLI，`SESSIONDAE_USE_MOCK_CLI=1` 回退内置桥接 `tools/mock-cli`；`pi` 为第二后端），浏览器通过 WebSocket 接入，既展示原始终端流，也展示由 OSC 协议解析出的气泡对话界面。默认以**本地配置模式**运行：读取应用自有配置文件 `~/.sessiondae/.sedae-config.yaml`（可用 `SESSIONDAE_CONFIG` 覆盖；可首次从 Claude / Codex 配置导入或手动填写 URL 与 API Key），无需飞书登录与 relay 服务器。

## 1. 进程与模块地图

- **HTTP/WS 服务**：`server/index.mjs`（启动编排）→ `startup/http-server.mjs`（门控 HTTP + 门控 WSS）→ `routes/router.mjs`（路由表）→ `routes/*.mjs`。
- **共享上下文**：`server/context.mjs` 的 `AppContext`（会话存储、PTY 管理器、协议解析器、传输通道、各服务实例）。
- **核心服务**（`server/services/`，280 个模块）：PTY 生命周期、结构化事件、会话存储、认证/登录门、本地配置、模型供应商、团队、派发、长任务、智能伙伴（Standby）、自动更新、跨节点访问等。
- **前端**：`client/src/main.ts` → `styles/index.css` + `modules/entry/part-1.ts`（应用入口）。见 [frontend/module-map.md](frontend/module-map.md)。
- **桌面外壳**：`desktop/launcher.mjs`（Node 启动器 + Edge 应用模式窗口）。见 [desktop.md](desktop.md)。

## 2. 启动顺序（`server/index.mjs`）

1. `--version/--help` 快速短路（不启动服务）。
2. `PrepareRuntimeBeforeStores`（`services/startup-roots.mjs`）：
   - 加载 shell rc / `.env` / 配置；
   - 不再加载 `~/.claude/settings.json` 作为运行时配置；
   - **本地模式（默认）**：读取应用自有 `~/.sessiondae/.sedae-config.yaml` → `ApplyLocalConfigToEnv` 写入 `process.env`（覆盖旧值，受管键可回收）→ **跳过**会回写配置的 `RunSettingsMigration_`；
   - relay 模式：保留启动迁移；
   - `EnsureAnthropicBaseUrlDefault_` 兜底（仅缺省时）。
3. 数据目录单实例锁（`services/data-dir-lock.mjs`）、CLI 能力探测（`services/cli-capability.mjs`：`sessionDae`/`pi --version` → `bubble` 能力）。
4. 核心对象：`SessionStore`、`PtyManager`、`SessionStorage`、`StructuredStorage`、`PtyParser`、`TokenLedger`、`session.db`（`node:sqlite`）。
5. 重置上次遗留的 running 会话 → `HistoryScanner` 导入 `~/.claude/projects` 历史会话 → `InitProviders` / `LoadModelsCache` → 本地配置服务（刷新 + 订阅热更新）→ 团队 / 派发 / Goals / 助手相关服务。
6. HTTP 与 WS 服务构建（登录门在唯一入口；WS `verifyClient` 401 拒绝）。
7. `listen`（端口占用自动回退随机内部端口，`SESSIONDAE_PORT_FALLBACK=0` 关闭）→ 写 `~/.sessionDae/server-port` → 启动本地配置监听 → 后台：迁移旧 scrollback、对账、会话重拉（预算 `SESSIONDAE_BOOT_RESPAWN_MAX`）、relay 子系统（**仅 relay 模式**）。

### 本地模式 vs relay 模式

| 能力 | local（默认） | relay |
|---|---|---|
| 模型配置来源 | 自有 `~/.sessiondae/.sedae-config.yaml`（只读 + 热更新）；设置页「模型」另存 `<data_dir>/model-settings.json`（仅用于选择模型） | relay 登录 + 60s config 轮询投影 |
| 登录门 | loopback 直接放行（`SESSIONDAE_LOCAL_OPEN=0` 可要求 token）；非 loopback 仍拒绝 | loopback 需 local-token / gate cookie；远程需 owner cookie/设备码 |
| 模型列表 | `{base_url}/v1/models` → 失败回退配置字段合成 | relay `/v1/models` → key → fallback |
| relay 子系统（machine client / device auth / 归档 / 助手桥） | **不启动** | 启动 |
| 自动更新 | 关闭（除非 `SESSIONDAE_AUTOUPDATE=1`） | 启动 |
| 会话 CLI 环境 | 每次 spawn fresh-read `.sedae-config.yaml`（网关/凭据/模型字段），并叠加 model-settings.json 的主模型/子代理族选择 | 既有 key/本地/代理逻辑 |

## 3. 请求与消息链路

```
浏览器 ──HTTP──▶ CreateGatedHttpHandler
                   ├─ HandleLocalTokenExchange_（GET /?local_token=… → cookie）
                   ├─ HandleHttpGate_（DecideGate_：internal → portal → local-open → loopback token/owner cookie → 非 loopback owner）
                   ├─ Router.handle（精确/模板路由）
                   ├─ /api/* 未命中 → JSON 404
                   └─ ServeStatic（SPA 回退）
浏览器 ──WS /ws──▶ verifyClient(DecideGate_) → connection.mjs
                   ├─ server-hello / session-list / session-status-snapshot / ui-prefs-snapshot / provider-list
                   └─ onmessage → WS_HANDLERS[type]（session-* / input* / dialog-respond / interrupt / ui-prefs-update …）
```

PTY 数据链路：`pty_manager.Spawn` → `HandlePtyData` → `PtyParser`（OSC 9998 状态 / 9999 上下文与 token）+ `structured-tap`（OSC 9997 结构化事件，16ms 批处理）→ `Broadcast/BroadcastSession`（`data` / `status` / `structured-event`）→ 同时落盘：`raw.log`、`structured.log`、`session.db`、`transcript-mirror` 快照。

## 4. 数据目录布局（默认 `~/.sessionDae/`，可 `SESSIONDAE_WEB_DATA_DIR` 覆盖）

| 路径 | 内容 |
|---|---|
| `sessions.json` | 会话元数据（schema v5：features、dispatch 字段、token 账本投影等） |
| `.sessiondae/.sedae-config.yaml` | 应用自有模型网关配置（默认位于 `<home>/.sessiondae/`，YAML；`SESSIONDAE_CONFIG` 可覆盖；旧 `<app_root>/config.json` 启动时自动迁移） |
| `sessions/<id>/` | `raw.log`（PTY 原字节）、`structured.log`、`session.db`（SQLite：events/messages 等）、transcript 快照 |
| `cli/sessions/<id>.jsonl` | 项目自有 CLI 的会话记录（`--resume` / `--continue`，`SESSIONDAE_CLI_SESSIONS_DIR` 可覆盖） |
| `skills/<name>/SKILL.md` | 应用自有技能目录（兼容 Claude skill 格式，`SESSIONDAE_SKILLS_DIR` 可覆盖；只读扫描，启动时确保目录存在） |
| `model-settings.json` | 设置页「模型」自有简单配置（仅用于选择模型） |
| `local-token` | 本机 loopback 交换用 token（0600；只读/损坏 fail-closed） |
| `local-provider-credential.json` | 本地 provider 登录 marker（relay 模式/兼容；本地模式**不依赖**） |
| `relay-device.json` / `key-credential.json` | relay / 业务 key 凭据（本地模式不读取、不要求） |
| `server-port` | 实际监听端口（`{port, host, machine_id, written_at_ms}`） |
| `app-profile/` | 桌面外壳的 Edge 独立用户目录 |
| `ui-prefs.json` / `models-cache.json` / `node-replay-state.json` | UI 偏好 / 模型列表缓存 / 节点回放进度 |

本地模式只读取自有 `~/.sessiondae/.sedae-config.yaml`（可由页面保存或手动编辑，经 `server/services/local-config.mjs` 监听热更新）；`~/.claude/settings.json` 与 `~/.codex/` 仅在用户选择「读取 Claude / Codex 配置」时作为导入源读取一次，绝不修改。

## 5. 关键设计约定

- **单实例**：同一数据目录只允许一个实例（`SESSIONDAE_DATA_DIR_LOCK=0` 可关闭）。
- **事件循环看门狗**：`[loop-stall]` 记录同步阻塞。
- **提交可信**：`input-submit` 走 `pty-submit`（原子帧 / 语义提交 / 旧式粘贴），`submit-verification` 校验回显、失败回填草稿；`submit-serial` 串行化同一会话的提交。
- **安全**：默认只绑 `127.0.0.1`；非 loopback 访问必须通过 owner cookie / 设备凭据；JSON body 大小、WS 帧 256KB 上限；密钥仅脱敏（尾号）出现。
