# 环境变量参考

> 配置文件：`sessionDae/server/.env`（见 `.env.example`，服务启动时由 `LoadEnvFile` 读取，优先级最高）；也可直接设置进程环境变量。本地模式下应用自有 `~/.sessiondae/.sedae-config.yaml`（YAML；`SESSIONDAE_CONFIG` 可覆盖，启动时自动把旧 `<app_root>/config.json` 迁移到该路径）的模型相关键优先于 `.env` / shell rc（由 `ApplyLocalConfigToEnv` 覆盖）。

## 核心

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `3000` | 监听端口；被占用时自动回退随机内部端口（`SESSIONDAE_PORT_FALLBACK=0` 关闭并致命退出） |
| `SESSIONDAE_AUTH_MODE` | `local` | `local`：本地自有配置文件直连（默认，零飞书/relay）；`relay`：飞书登录 + relay 下发配置 |
| `SESSIONDAE_CONFIG` | `~/.sessiondae/.sedae-config.yaml` | 应用自有配置文件路径（本地模式唯一运行时配置来源；YAML `{version, source, base_url, api_key, model?, models?}`，读取兼容 JSON；设置 `SESSIONDAE_WEB_DATA_DIR` 时默认在 `<data_dir>/.sedae-config.yaml`） |
| `SESSIONDAE_MODEL_SETTINGS` | `<data_dir>/model-settings.json` | 设置页「模型」的自有简单配置（仅用于选择模型：`{version, claude:{main_model, models:{opus,sonnet,haiku}, efforts}, codex:{model}}`；不读写 Claude/Codex 配置） |
| `SESSIONDAE_CLAUDE_SETTINGS` | `<home>/.claude/settings.json` | 「读取 Claude 配置」导入来源路径（只读，不再自动加载） |
| `SESSIONDAE_CODEX_HOME` / `CODEX_HOME` | `<home>/.codex` | 「读取 Codex 配置」导入来源目录（读取其中的 `config.toml` / `auth.json`，只读） |
| `SESSIONDAE_LOCAL_OPEN` | `1` | 本地模式下 loopback 免 token 通过登录门；`0` 回归 local-token / cookie 要求 |
| `SESSIONDAE_RELAY_DISABLED` / `SESSIONDAE_RELAY_DISABLE` | local 模式强制关闭 | relay 模式下的 relay 子系统开关（两种拼写均识别） |
| `SESSIONDAE_CLI_PATH` | 项目自有 CLI `cli/sessiondae.cmd|sh` → 旧版 `sessionDae/cli` → `tools/mock-cli/mock-cli.cmd|sh` | 会话/无头调用使用的 CLI；项目自有 CLI 需 `--version >= 2.1.87` 才启用气泡臂（当前输出 `2.1.300 (sessionDae CLI 1.0.0)`） |
| `SESSIONDAE_USE_MOCK_CLI` | — | 设为 `1` 时优先使用内置开发桥接 `tools/mock-cli`（离线/测试用；实时模式由 `MOCK_CLI_LIVE=1` 控制） |
| `SESSIONDAE_SKILLS_DIR` | `<data_dir>/skills` | 应用自有技能目录（兼容 Claude `SKILL.md` 格式；默认 `~/.sessionDae/skills/<name>/SKILL.md`；只读扫描，不读写 `~/.claude/skills`） |
| `SESSIONDAE_CLI_SESSIONS_DIR` | `<data_dir>/cli/sessions` | 项目自有 CLI 的会话记录目录（`<session-id>.jsonl`，用于 `--resume` / `--continue`） |
| `PI_CLI_PATH` | `<workspace>/pi/.../dist/pi` | `pi` 后端 CLI（可选） |
| `SESSIONDAE_CLIENT_DIST` | `<sessionDae>/client/dist` | 前端构建产物目录 |
| `SESSIONDAE_WEB_DATA_DIR` | `<home>/.sessionDae` | 数据目录（会话、token、缓存、桌面 profile） |
| `SESSIONDAE_BIND` | 容器 `0.0.0.0`，否则 `127.0.0.1` | 绑定地址 |
| `SESSIONDAE_AUTOUPDATE` | local 模式默认关闭（`1` 强制开启） | 自动更新客户端 |
| `SESSIONDAE_WEB_PORT` | — | 给子工具/开发代理提示端口（非服务自身监听） |

## 会话治理

| 变量 | 默认 | 说明 |
|---|---|---|
| `SESSIONDAE_MAX_ACTIVE_SESSIONS` | `50` | 非终态会话上限 |
| `SESSIONDAE_IDLE_SUSPEND_MIN` | `30` | 空闲自动挂起分钟数；`0` 关闭 |
| `SESSIONDAE_IDLE_SUSPEND_KEEP_ACTIVE` | `10` | 活跃会话数 ≤ N 时不挂起（地板） |
| `SESSIONDAE_BOOT_RESPAWN_MAX` | `20` | 启动时自动重拉会话上限 |

## 界面/渲染

| 变量 | 默认 | 说明 |
|---|---|---|
| `SESSIONDAE_STRUCTURED_RENDER` | `1` | OSC 9997 结构化事件总开关（`0` 纯 xterm） |
| `SESSIONDAE_BUBBLE_RENDER` | `1` | 原生气泡渲染臂（`0` 回退兼容臂；会话在创建时按能力探测盖戳） |
| `SESSIONDAE_BUBBLE_HISTORY` | `1` | 历史回填（`0` 关闭回填通道） |
| `SESSIONDAE_DB_STORAGE` | `1` | `session.db` 双写开关 |
| `SESSIONDAE_DISABLE_MOUSE` | `1` | 禁用 CLI SGR 鼠标跟踪（保留原生选择复制） |
| `SESSIONDAE_WHEEL_SYNTH` | `1` | 客户端合成滚轮报告 |
| `SESSIONDAE_WHEEL_DEBUG` | `1` | 滚轮异常被动记录（`~/.sessionDae/wheel-debug.log`） |

## 助手功能（默认关闭）

| 变量 | 说明 |
|---|---|
| `SESSIONDAE_LONG_TASKS=1` | 启用长任务（`ctx.long_tasks`） |
| `SESSIONDAE_STANDBY=1` | 启用 24h 智能伙伴（需长任务开启；portal 模式拒绝） |
| `SESSIONDAE_WSL_WORK_ITEMS=1` | Windows 上让智能伙伴的工作项会话跑在 WSL 的 Linux 沙箱里（`sandbox: wsl`；启动脚本检测到已安装 WSL 发行版时默认开启，`0` 关闭；要求 WSL 内有 `bwrap`/`socat`/`rg`/`git` 与 `~/.local/bin/sessionDae`，并在 `/etc/wsl.conf` 关闭 interop） |
| `SESSIONDAE_STANDBY_CLI_PATH` | 智能伙伴无头进程（唤醒 coordinator / 记忆整理）使用的 CLI。不设时：主 CLI 是项目自有 CLI 时直接使用自有 CLI（已实现无头协议）；主 CLI 是 `mock-cli` 且本地模式时自动发现 `PATH` 上的官方 Claude Code CLI（`claude`），找不到再用项目自有 CLI；可显式指向任意兼容 CLI |
| `SESSIONDAE_GOALS=0` | 关闭 Goals 服务（默认开启） |

## 调试 / 运维

| 变量 | 说明 |
|---|---|
| `SESSIONDAE_RELAY_BASE_URL` | relay 服务器（默认 `https://relay.sessiondae.invalid:11002`） |
| `SESSIONDAE_RELAY_DISABLED=1` | 跳过 relay 注册与 session-sync 句柄 |
| `SESSIONDAE_LINK_SUPERVISOR=0` | 关闭 relay 链路监督器 |
| `SESSIONDAE_LOOP_TRACE` / `SESSIONDAE_LOOP_STALL_*` | 事件循环停顿取证/告警 |
| `SESSIONDAE_DEBUG_ENV=1` | 启动环境加载调试输出 |
| `SESSIONDAE_DATA_DIR_LOCK=0` | 允许同一数据目录并行实例（不推荐） |
| `SESSIONDAE_PUBLIC_ORIGIN` | 反向代理对外 origin（开启跨站 cookie 模式） |
| `SESSIONDAE_EXTERNAL_ADDRESS` | 仅日志展示的对外访问地址 |
| `SESSIONDAE_DESKTOP_BROWSER` | 桌面外壳指定浏览器可执行文件路径 |
| `SESSIONDAE_LAUNCHER_ROOT` | 桌面外壳（尤其 SEA 单文件 exe）指定的项目根 |
| `SESSIONDAE_NODE_PATH` | SEA 单文件模式下用于运行服务端的 Node 可执行文件（默认 `node`） |
| `MOCK_CLI_DUMP_ENV_PATH` | 内置桥接 CLI 调试钩子：启动时把模型相关 env 写入该文件（集成测试用，含凭据，勿长期开启） |
| `SESSIONDAE_CLI_TIMEOUT_MS` | 项目自有 CLI 单次模型请求超时毫秒数（默认 `600000`） |
| `SESSIONDAE_CLI_MAX_STEPS` | 项目自有 CLI 工具循环步数上限（默认 `40`，上限 `200`；`--max-turns` 可覆盖） |
| `SESSIONDAE_CONTEXT_LIMIT` | 项目自有 CLI 上下文 token 上限（默认 `200000`，最小 `8192`；超过 82% 自动压缩） |
| `SESSIONDAE_MAX_TOKENS` | 项目自有 CLI 单次回复 `max_tokens`（默认 `8192`） |
| `SESSIONDAE_STRUCTURED_OUTPUT_RETRIES` | `--json-schema` 的 `StructuredOutput` 校验失败重试上限（默认 `5`） |
| `SESSIONDAE_PRICING` / `MOCK_CLI_PRICING` | 覆盖价目表 JSON（项目自有 CLI 同样读取；未设置时使用 `cli/pricing.json`） |

## 反馈（`/api/feedback/*`）

| 变量 | 说明 |
|---|---|
| `GITHUB_FEEDBACK_TOKEN` | 反馈提交直接创建 Issue 的 fine-grained PAT（仅目标仓库 `issues:write`）；未配置时降级为用系统默认浏览器打开 GitHub 预填新建 Issue 页面（无需 token） |
| `GITHUB_TOKEN` | 与上者等效的备选（通用 token，建议改用 `GITHUB_FEEDBACK_TOKEN`） |
| `SESSIONDAE_FEEDBACK_REPO` | 反馈 Issue 目标仓库（`owner/repo`，默认 `gain1221/sessionDaemon`） |
| `SESSIONDAE_FEEDBACK_OPEN_BROWSER=0` | 无 token 降级时不自动打开浏览器，只返回预填 URL（测试用） |
| `SESSIONDAE_CLI_DEBUG=1` | 项目自有 CLI 将 MCP warning 等调试信息写到 stderr（`--verbose` 也会输出） |

## 测试/工具脚本

| 变量 | 说明 |
|---|---|
| `SESSIONDAE_WEB_PORT`（dev.mjs） | `scripts/dev.mjs` 传给 Vite 代理的后端端口 |
