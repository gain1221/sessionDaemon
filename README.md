# sessionDae

sessionDae（全称 **session-daemon**）是一个「多会话 AI 编程 Agent」的本地 Web 控制台：每个会话在一个真实 PTY 里运行 CLI，浏览器同时展示终端流与结构化的气泡对话界面；既可以在浏览器里使用，也可以通过桌面外壳像普通软件一样打开。

> 命名约定：短写用 `sessionDae`（命令、包名、可执行文件、数据目录 `~/.sessionDae`）；全称用 `session-daemon`；环境变量统一 `SESSIONDAE_` 前缀（如 `SESSIONDAE_AUTH_MODE`）。

默认采用**本地配置直连**模式：应用维护一份自有配置文件 `~/.sessiondae/.sedae-config.yaml`（YAML 格式，可用 `SESSIONDAE_CONFIG` 覆盖），其中保存网关地址 `base_url`、密钥 `api_key` 与可选的 `model` / `models`，无需登录或额外的配置服务器；不再自动读取 `~/.claude/settings.json`。首次没有该文件时，页面会提供三种配置方式：**读取 Claude 配置**（只读导入 `~/.claude/settings.json`）、**读取 Codex 配置**（只读导入 `~/.codex/config.toml` / `auth.json`）或**自己填写 URL 和 API Key**，结果写入自有 `~/.sessiondae/.sedae-config.yaml`。

## 主要功能

- **多会话 PTY 终端 + 气泡对话**：OSC 9997/9998/9999 协议解析、结构化事件折叠、Markdown / 代码高亮 / 公式 / 图片 / PDF / Office 预览。
- **本地模型配置**：应用自有 `~/.sessiondae/.sedae-config.yaml`（支持从 Claude / Codex 配置一次性导入或手动填写 URL + API Key），修改后自动热更新；左下角「本地配置」查看配置摘要、脱敏密钥与模型列表，也可随时切换配置方式。
- **智能体、团队与派发**：Agent Teams（侧栏「团队」入口创建/管理团队；lead 与成员会话由自有 CLI 以团队模式运行，支持共享任务列表、任务认领/提交/心跳、队友消息、加人与 `/<团队名> <prompt>` 斜杠派发，消息/任务落盘在 `~/.claude/teams/<team_id>/`）、Goals、长任务（Long Tasks）。
- **智能伙伴（Standby）**：常驻助手，支持记忆、定时任务、审批、配对与桌面宠物。
- **反馈**：反馈表单与提交（附带终端尾部回传）。
- **桌面外壳**：Node 启动器 + 系统 Edge 应用模式窗口，单实例、守护重启、退出清理。

## 前置条件

- Node.js ≥ 22（开发环境为 24.18.0）
- Windows 11（自带 Microsoft Edge / WebView2，用于桌面应用窗口）；macOS / Linux 亦可
- 无需 Rust、.NET、C++ 编译工具链

## 目录

| 目录 | 说明 |
|---|---|
| `server/` | 后端服务（Node ESM，入口 `index.mjs`） |
| `cli/` | 项目自有本地 CLI（交互 PTY/OSC 协议 + 无头 `-p` 模式 + 本地工具/技能/MCP） |
| `client/` | 前端源码（Vite + React 19 + TypeScript） |
| `desktop/` | 桌面启动器（Node 启动器 + Edge 应用窗口） |
| `scripts/` | 本地脚本：安装、构建、启动、开发模式、测试 |
| `tools/` | 开发期工具：内置开发桥接 CLI（`mock-cli`，开发/离线回退）、浏览器 e2e、图标生成 |
| `docs/` | 架构、协议、环境变量、CLI、模块地图、排障 |

## 快速开始

```bash
# 1. 安装依赖（server + client + tools）
node scripts/install.mjs

# 2. 构建前端（输出 client/dist）
node scripts/build.mjs

# 3. 启动服务（默认 http://127.0.0.1:3000）
node scripts/start.mjs
```

> 详细说明见 [docs/setup.md](docs/setup.md)，常见问题见 [docs/troubleshooting.md](docs/troubleshooting.md)。
> 桌面形态：`desktop/sessionDae.vbs`（无控制台窗口）、`node desktop/launcher.mjs`（Edge 应用窗口）或桌面快捷方式 `sessionDae`
> （`desktop/install-shortcut.ps1` 创建；可选单文件启动器 `node desktop/build-exe.mjs` → `desktop/dist/sessionDae.exe`）。
>
> **本地配置直连**：默认 `SESSIONDAE_AUTH_MODE=local`，启动即读取应用自有 `~/.sessiondae/.sedae-config.yaml`（`base_url` / `api_key` / 可选 `model`、`models`），
> 修改该文件自动热更新。首次没有该文件时，页面提供「读取 Claude 配置 / 读取 Codex 配置 / 自己填写 URL 和 API Key」三种方式（Claude、Codex 原文件只读不改）；页面左下角「本地配置」可查看配置摘要、脱敏密钥与模型列表，或更换配置方式。
>
> **项目自有 CLI**：主会话默认由项目自带的 `cli/`（sessionDae CLI）在 PTY 中运行，直连自有 `~/.sessiondae/.sedae-config.yaml` 的模型网关，支持流式回复、本地工具（`Bash` / `Read` / `Write` / `Edit` / `Glob` / `Grep`）、权限确认对话框、`/model` `/effort` `/compact` 等交互命令、会话持久化（`~/.sessionDae/cli/sessions`）、本地技能（`~/.sessionDae/skills/<name>/SKILL.md`，兼容 Claude skill 格式，可用 `SESSIONDAE_SKILLS_DIR` 覆盖）以及 `-p` 无头模式（`--output-format text|json|stream-json`、`--json-schema` 结构化输出、`--mcp-config` stdio MCP、`--include-partial-messages`）。详见 [docs/cli.md](docs/cli.md)。`SESSIONDAE_CLI_PATH` 可替换为其他兼容 CLI；`SESSIONDAE_USE_MOCK_CLI=1` 可切回开发/离线桥接 `tools/mock-cli`（默认 `MOCK_CLI_LIVE=1` 实时模式，`MOCK_CLI_LIVE=0` 离线演示）。
>
> **Agent Teams 团队协作**：侧栏页脚「团队」可创建团队（名称 / 工作区 / lead agent / 成员）、查看团队分屏视图（`Viewing team:` 顶栏）、更换 leader 与解散；成员会话由服务端 `team-spawner` 注入 7 个 `SESSIONDAE_TEAM_*` 环境变量并拉起自有 CLI 团队模式，CLI 提供 `TaskCreate` / `TaskList` / `TaskGet` / `TaskUpdate` / `SendMessage` / `SpawnTeammate` 六个团队工具、团队系统提示、任务心跳与退出释放，运行中收到的 `<teammate-message>` 会自动排队处理（权限对话框期间不误触）；任意会话也可用 `/<团队名> <prompt>` 向团队 lead 排任务。团队目录 `~/.claude/teams/<team_id>/`（`meta.json` / `tasks.json` / `messages.jsonl` / `events.log`）。详见 [docs/cli.md](docs/cli.md) §5 与 [docs/protocol.md](docs/protocol.md)。
>
> **智能伙伴**：唤醒与记忆整理等无头进程使用 Claude Code 兼容无头协议（`-p --output-format stream-json --json-schema --mcp-config --allowedTools`），项目自有 CLI 已实现同一协议，主 CLI 为自有 CLI 时直接使用自有 CLI；仅当主 CLI 回退 `mock-cli` 时才尝试自动发现 `PATH` 上的官方 `claude` CLI，找不到再用自有 CLI；也可用 `SESSIONDAE_STANDBY_CLI_PATH` 显式指定；配对本机浏览器自动完成（重启电脑无需重新生成令牌），详见 [docs/troubleshooting.md](docs/troubleshooting.md)。

## 验证

```bash
node scripts/test.mjs              # 后端/桥接 CLI 测试 + 前端类型检查/vitest
node scripts/test.mjs --e2e        # + 浏览器端到端（系统 Edge）
node tools/e2e/run-teams-e2e.mjs   # 浏览器端到端：侧栏「团队」创建/更换 lead/查看/解散
```

## 文档

- [docs/architecture.md](docs/architecture.md) — 服务端启动编排、模块地图、数据目录
- [docs/protocol.md](docs/protocol.md) — HTTP 路由、WebSocket 消息、OSC 9997/9998/9999 协议
- [docs/cli.md](docs/cli.md) — 项目自有 CLI：交互/无头模式、工具、权限、技能、MCP、结构化输出
- [docs/environment.md](docs/environment.md) — 环境变量表
- [docs/setup.md](docs/setup.md) — 安装、构建、启动、开发模式
- [docs/troubleshooting.md](docs/troubleshooting.md) — 常见故障排查
- [docs/desktop.md](docs/desktop.md) — 桌面外壳说明
- [docs/frontend/module-map.md](docs/frontend/module-map.md) — 前端模块地图
