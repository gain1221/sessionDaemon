# 安装、构建与启动

## 前置条件

- **Node.js ≥ 22**（本机验证 24.18.0），npm 可用
- Windows 11（自带 Microsoft Edge / WebView2，用于桌面应用窗口）；macOS / Linux 亦可
- 无需 Rust / .NET / C++ 编译工具链
- 本地模式使用应用自有配置文件 `~/.sessiondae/.sedae-config.yaml`（YAML 格式，可用 `SESSIONDAE_CONFIG` 覆盖；旧版 `<项目目录>/config.json` 启动时会自动迁移），内容示例：
  ```yaml
  version: 1
  source: manual          # manual | claude | codex
  base_url: https://api.deepseek.com/anthropic
  api_key: sk-…
  model: deepseek-v4-flash
  models:
    - deepseek-v4-flash
  ```
- 首次没有配置文件时无需手写：启动后页面会展示三种配置方式——读取 Claude 配置（`~/.claude/settings.json`，只读导入）、读取 Codex 配置（`~/.codex/config.toml` + `auth.json`，只读导入）、自己填写 URL 和 API Key

## 1. 安装依赖

```bash
cd <项目目录>
node scripts/install.mjs
```

脚本会：检查 Node 版本 → 安装 `server/`、`client/`、`tools/` 的 npm 依赖 → 探测 `node-pty` 能否加载 → 复制 PDF cmap 到 `client/public/`。
可选参数：`--skip-tools`、`--skip-server`、`--skip-client`。

## 2. 构建前端

```bash
node scripts/build.mjs            # 同步静态资源 + vite build → client/dist
```

产物：`client/dist/index.html` 与 `client/dist/assets/*`（vendor-react / vendor-misc / vendor-katex / vendor-xterm / vendor-pdf 分包 + 懒加载 chunk：pdf-preview / office-content / attachment-upload）。

## 3. 启动服务

```bash
node scripts/start.mjs                 # 默认 http://127.0.0.1:3000
node scripts/start.mjs --port 3456
```

- 默认本地模式（`SESSIONDAE_AUTH_MODE=local`），只读取应用自有 `~/.sessiondae/.sedae-config.yaml`（不再自动读取 `~/.claude/settings.json`）；
- 主会话默认由项目自有 CLI `cli/`（`cli/sessiondae.cmd` / `cli/sessiondae`）运行：直连 `~/.sessiondae/.sedae-config.yaml` 配置的模型网关（`base_url` + `api_key`），支持流式回复、本地工具（`Bash` / `Read` / `Write` / `Edit` / `Glob` / `Grep`）、权限确认、会话持久化、本地技能与 `-p` 无头模式；详见 [cli.md](cli.md)；
- 本地技能目录默认 `~/.sessionDae/skills/<name>/SKILL.md`（兼容 Claude skill 格式，可用 `SESSIONDAE_SKILLS_DIR` 覆盖）；把技能文件夹复制进去后新建会话即可使用；
- 可选回退：`SESSIONDAE_USE_MOCK_CLI=1` 使用内置开发桥接 `tools/mock-cli`（`scripts/start.mjs` / `dev.mjs` / 桌面壳默认设置 `MOCK_CLI_LIVE=1` 实时直连网关；`MOCK_CLI_LIVE=0` 为离线演示）；`SESSIONDAE_CLI_PATH=<可执行文件路径>` 可指定其他兼容 CLI；
- 配置样例见 `server/.env.example`（复制为 `server/.env` 后按需修改）。

启动后打开 `http://127.0.0.1:3000/`：无需登录即可进入（本地模式 loopback 放行）。若还没有 `.sedae-config.yaml`，页面会显示首次配置页，可选择「读取 Claude 配置 / 读取 Codex 配置 / 自己填写 URL 和 API Key」，配置会写入 `~/.sessiondae/.sedae-config.yaml`（YAML）。左下角「本地配置」可查看配置路径/来源/网关/脱敏密钥/模型列表，或更换配置方式；直接修改 `.sedae-config.yaml` 后自动热更新，无需重启。

## 4. 开发模式（热更新）

```bash
node scripts/dev.mjs
# 后端 http://127.0.0.1:3000  |  Vite 开发服务器 http://127.0.0.1:5173（/api /ws 代理到后端）
```

## 5. 桌面应用

```bash
node desktop/launcher.mjs         # 启动服务 + Edge 应用模式窗口（窗口关闭即停服）
node desktop/launcher.mjs --dry-run   # 只打印启动计划
```

- 双击 `desktop/sessionDae.vbs`（无控制台窗口）或桌面快捷方式 `sessionDae`（`desktop/install-shortcut.ps1` 创建）；
- 可选单文件启动器：`node desktop/build-exe.mjs` → `desktop/dist/sessionDae.exe`（详见 [desktop.md](desktop.md)）。

## 6. 测试

```bash
node scripts/test.mjs            # 后端/桥接 CLI 测试 + 前端类型检查/vitest
node scripts/test.mjs --e2e      # 追加浏览器端到端（系统 Edge + 内置桥接 CLI）
```

## 目录速览

见 [README.md](../README.md)。数据目录默认 `~/.sessionDae`（`SESSIONDAE_WEB_DATA_DIR` 可隔离）。
