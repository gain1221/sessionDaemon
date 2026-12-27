# 桌面外壳（sessionDae 桌面应用）

目标：像打开独立软件一样启动 sessionDae，无需手动开终端、记端口或手动登录；同时保持极轻（**不捆绑 Chromium/Electron**）。

## 方案

**Node 启动器 + 系统 Edge 应用模式窗口（`msedge --app=… --user-data-dir=<独立目录>`）**

- 复用 Windows 11 自带的 Microsoft Edge / WebView2（macOS/Linux 使用 Chromium 系浏览器 `--app` 或 `open`/`xdg-open` 回退）；
- 独立 `--user-data-dir`（`~/.sessionDae/app-profile`）→ 独立进程组、独立窗口（无地址栏/标签栏）、不与日常浏览器共享 cookie，重复启动聚焦/再开窗口；
- 启动器为纯 Node ESM（`desktop/launcher.mjs`，零第三方依赖），可选通过 Node SEA 打成单文件 `sessionDae.exe`（不带浏览器内核）。

对比备选：Electron（内嵌 Chromium，150–250MB，过重）；Tauri 2（约 5–15MB 但需要 Rust + MSVC 工具链，本机未安装）；Neutralinojs（小但生态有限）。综合「效果好 + 轻 + 本机可立即使用」，选择系统 Edge 应用模式。

## 组成

| 文件 | 作用 |
|---|---|
| `desktop/launcher.mjs` | 启动器：单实例锁 → 选空闲端口 → 拉起 `server/index.mjs`（本地模式）→ 等待 `/api/health` → 读 `~/.sessionDae/local-token` → 打开 Edge 应用窗口 → 守护/重启/退出清理 |
| `desktop/sessionDae.vbs` | 无控制台黑窗启动 `node desktop\launcher.mjs`（快捷方式默认目标） |
| `desktop/sessionDae-app.cmd` | 命令行入口（保留控制台看日志） |
| `desktop/assets/icon.ico` / `icon.png` | 应用图标（`tools/make-icon.mjs` 生成：深蓝圆角方块 + 浅黄 `>_` 提示符，多尺寸 ICO） |
| `desktop/install-shortcut.ps1` | 在桌面与开始菜单创建 `sessionDae.lnk`（优先指向 `desktop/dist/sessionDae.exe`，否则 `sessionDae.vbs`；带图标） |
| `desktop/build-exe.mjs` | 可选：rolldown 把启动器打成 CJS → Node SEA（`--experimental-sea-config` + postject）→ `desktop/dist/sessionDae.exe`；Windows 下把 PE 子系统从 CUI 改为 GUI，双击/快捷方式不再弹出终端窗口，直接打开应用页面 |
| `desktop/error.html` | 启动失败错误页（显示原因与日志路径） |

## 使用

```bash
node scripts/build.mjs           # 先构建前端（desktop 需要 client/dist）
node desktop/launcher.mjs        # 启动服务 + 应用窗口
node desktop/launcher.mjs --dry-run    # 打印计划（端口、服务命令、浏览器路径、窗口参数）
node desktop/launcher.mjs --no-window  # 只启动并守护服务
powershell -ExecutionPolicy Bypass -File desktop/install-shortcut.ps1   # 创建快捷方式
node desktop/build-exe.mjs       # 可选：生成 desktop/dist/sessionDae.exe（约 90MB，复用系统 Node 运行服务）
```

## 生命周期

1. **单实例**：`~/.sessionDae/desktop-launcher.lock`（`{pid, port, started_at}`）；已有存活实例时仅用同一 profile 再开一次窗口 URL 后退出；异常残留的锁会被接管。
2. **启动服务**：`SESSIONDAE_AUTH_MODE=local`、`SESSIONDAE_RELAY_DISABLED=1`、`SESSIONDAE_LOCAL_OPEN=1`、`SESSIONDAE_CLIENT_DIST=<client/dist>`、`SESSIONDAE_WEB_DATA_DIR`；stdout/stderr 追加到 `sessionDae/logs/server.out.log` / `server.err.log`（>5MB 截断轮转）。
   - **端口复用**：优先沿用上次端口（`~/.sessionDae/desktop-port`；残留锁里的端口也沿用），只有被占用时才另选空闲端口——`http://127.0.0.1:<port>` 这个 origin 跨重启不变，浏览器 localStorage 里的智能伙伴配对令牌 / 偏好得以保留。命令行参数 `--port` 或环境变量 `PORT` 可显式指定端口。
3. **就绪判定**：轮询 `GET /api/health`（30s 超时）→ 读取 `local-token` → 打开 `http://127.0.0.1:<port>/?local_token=<token>`（服务端 302 清掉地址栏 token 并设置 HttpOnly cookie）。
4. **守护**：服务异常退出 → 退避重启 1s/2s/4s/8s；15s 内连续快速失败超过 5 次 → 停止并打开 `desktop/error.html`。应用内「重启」导致的服务退出同样会被重新拉起（窗口保持/重连）。
5. **退出**：应用窗口进程退出（窗口关闭）→ `taskkill /T /F`（Windows）或 SIGTERM 结束服务树（含 PTY/CLI 子进程）→ 释放锁 → 启动器退出；无残留后台服务。
6. **SEA 单文件**：`sessionDae.exe` 从自身所在目录向上查找包含 `server/index.mjs` 与 `client/dist/index.html` 的项目根（或 `SESSIONDAE_LAUNCHER_ROOT`）；服务端使用系统 `node`（可用 `SESSIONDAE_NODE_PATH` 覆盖）运行。Windows 版 exe 构建时会写入 GUI 子系统标志（PE Subsystem=2），双击或点击快捷方式**不会出现黑色终端窗口**，直接打开 Edge 应用页面；关闭该页面窗口即自动结束后台服务与启动器。

## 跨平台

- macOS：`/Applications/Microsoft Edge.app`、`Google Chrome.app`、`Chromium.app` 的 `--app=`；否则 `open <url>`。
- Linux：`microsoft-edge` / `google-chrome` / `chromium` `--app=`；否则 `xdg-open <url>`。
- 回退模式（无 Chromium 系浏览器）：用系统默认浏览器打开，启动器保持运行守护服务，直到 Ctrl+C / 结束进程（不会因 `cmd start` 立即返回而误判窗口关闭）。

## 面向用户分发（无需安装 Node）

`node scripts/pack.mjs` 生成自包含分发包（Windows x64）：

- `release/sessionDae/`（约 105MB）与 `release/sessionDae-<version>-windows-x64.zip`（约 40MB；`process.platform` 的 `win32` 在文件名中显示为 `windows`）；
- 内置便携 Node 运行时 `runtime/node.exe`（复制构建机 Node，要求 ≥22）；服务端、项目自有 CLI（`cli/sessiondae.cmd` 等包装脚本优先使用 `..\runtime\node.exe`）、无头子进程与 PATH 上的 `node` 调用全部使用它，用户机器无需安装 Node；
- 三个 Windows 原生 exe 由 `desktop/win/*.cs` 经系统自带 .NET Framework 4.x `csc.exe` 编译（约 22KB，带新图标；无需 .NET SDK）：
  - `sessionDae.exe`：应用启动器（无控制台窗口），用 `runtime\node.exe` 运行 `desktop\launcher.mjs` 后自身退出；
  - `install.exe`：安装器 —— 复制到 `%LOCALAPPDATA%\Programs\sessionDae`、创建桌面/开始菜单快捷方式（指向安装目录的 `sessionDae.exe`）、在安装包所在文件夹放 `sessionDae.lnk`、把 `<安装目录>\cli` 加入用户 PATH（保留注册表值类型/大小写、幂等去重、广播环境变量变更）、启动应用；
  - `uninstall.exe`：卸载器 —— 结束安装目录下的进程、删除桌面/开始菜单快捷方式、从用户 PATH 移除 `<安装目录>\cli`、延时删除安装目录（保留 `~/.sessionDae` 用户数据）；
- 不使用 `install.cmd` / `sessionDae.vbs`；用户解压后双击 `install.exe` 安装，之后从桌面快捷方式或 `sessionDae.exe` 启动；
- 图标：`tools/make-icon.mjs` 生成深蓝圆角方块 + 浅黄 `>_` 的多尺寸 `icon.ico`（16/24/32/48/64/128/256）与 `icon.png`，并嵌入三个 exe（快捷方式直接使用 exe 图标）；
- 精简项：不带 `client/node_modules`、`tools/`、测试目录与 `.env`；`server/node_modules` 去掉 `*.pdb`/`*.map`、node-pty 源码与多平台预编译（保留 `build/Release` Windows 二进制）；
- 打包脚本参数：`--skip-build`（跳过前端构建）、`--no-zip`（只生成目录）、`--out <dir>`（输出目录）；
- 安装/卸载测试可用隐藏参数隔离目录与注册表键：install.exe `--dir --source --desktop-dir --startmenu-dir --reg-key --no-path --no-desktop --no-startmenu --no-launch --silent`；uninstall.exe `--dir --desktop-dir --startmenu-dir --reg-key --no-path --no-desktop --no-startmenu --no-confirm --silent`。

## 测试

`tools/mock-cli/launcher.test.mjs`（`node --test tools/mock-cli/launcher.test.mjs`）：纯函数（URL、窗口参数、退避、浏览器探测、PID 存活）+ `--no-window` 生命周期冒烟（拉起服务→就绪→写锁→退出）。`scripts/test.mjs` 自动包含。
