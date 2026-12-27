# 故障排查

## 端口被占用

- 现象：启动日志 `无法监听` 后服务仍继续运行，但配置端口不可用。
- 说明：默认会自动回退到随机内部端口（`SESSIONDAE_PORT_FALLBACK` 默认开启），实际端口写入 `~/.sessionDae/server-port`（`{port, host, machine_id, written_at_ms}`），桌面外壳也通过健康检查/该文件定位。
- 需要固定失败：设置 `SESSIONDAE_PORT_FALLBACK=0`；或改 `PORT`（`server/.env` 或 `--port`）。

## `node-pty` 安装/加载失败

- 现象：`node scripts/install.mjs` 提示 `node-pty 无法加载`，或启动时 `Cannot find module '@homebridge/node-pty-prebuilt-multiarch'`。
- 处理：
  1. 使用 Node 22 LTS 运行时（预编译包覆盖最全）；本机 Node 24.18.0 已验证可加载；
  2. 删除 `server/node_modules` 后重新 `npm install`；
  3. 仍失败时，可在 `server/pty-manager.mjs` 把导入替换为 `@lydell/node-pty`（API 兼容）并安装该包。

## 找不到 CLI / 会话创建失败

- 现象：会话创建后报 ENOENT，或能力探测日志 `sessionDae probe spawn failed`。
- 说明：`SESSIONDAE_CLI_PATH` 未设置时，服务默认使用项目自有 CLI `cli/sessiondae.cmd`（Windows）/ `cli/sessiondae`（POSIX）；可用 `SESSIONDAE_USE_MOCK_CLI=1` 回退到 `tools/mock-cli`（开发/离线桥接；实时模式由 `MOCK_CLI_LIVE=1` 控制，`MOCK_CLI_LIVE=0` 为离线演示回复）。项目自有 CLI 直接读取自有 `~/.sessiondae/.sedae-config.yaml` / 会话注入的 `ANTHROPIC_*` 环境变量，内置本地工具（Bash / Read / Write / Edit / Glob / Grep）与技能、MCP、无头模式，详见 [cli.md](cli.md)。
- 确认自有 CLI 可用：`node cli/index.mjs --version` 应输出 `2.1.300 (sessionDae CLI 1.0.0)`；也可直接 `node cli/index.mjs -p "你好"` 测试。
- 使用其他 CLI：`server/.env` 中设置 `SESSIONDAE_CLI_PATH=...`（需要 ≥ 2.1.87 才启用气泡渲染臂；低于该版本降级为 xterm 兼容模式）；若真实 CLI 是 `.cmd/.bat` 包装器，探测已自动经 shell 启动（`services/cli-capability.mjs`）。

## 首次启动出现「本地配置」门 / `.sedae-config.yaml` 缺失或格式错误

- 现象：页面出现全屏「本地配置」门（徽标「首次配置」），状态为 `未生效（LOCAL_CONFIG_MISSING / LOCAL_CONFIG_INVALID / LOCAL_CONFIG_MISSING_BASE_URL / LOCAL_CONFIG_MISSING_API_KEY）`。
- 说明：本地模式只读取应用自有配置文件 `~/.sessiondae/.sedae-config.yaml`（YAML 格式；可用 `SESSIONDAE_CONFIG` 覆盖），**不会**自动读取 `~/.claude/settings.json`。旧版 `<项目目录>/config.json` 首次启动会自动迁移为这份 YAML（不删除旧文件）。
- 修复：在配置门中三选一——「读取 Claude 配置」（只读导入 `~/.claude/settings.json` 的 `env.ANTHROPIC_BASE_URL` 与 token，转存到 `.sedae-config.yaml`）、「读取 Codex 配置」（只读导入 `~/.codex/config.toml` 的 `model_providers.<id>.base_url` 与 `env_key` / `experimental_bearer_token` 或 `auth.json` 的 `OPENAI_API_KEY`）、或「自己填写 URL 和 API Key」。
- 也可以手动编辑 `~/.sessiondae/.sedae-config.yaml`（示例见面板内「查看配置示例」）：
  ```yaml
  version: 1
  source: manual
  base_url: https://api.deepseek.com/anthropic
  api_key: sk-…
  model: deepseek-v4-flash
  models:
    - deepseek-v4-flash
  ```
  修正后点击「重新检测」或等待热更新（读取同时兼容 YAML 与 JSON 内容）。

## 重启后原会话里模型不回复（旧回复被吞/并进旧气泡）

- 现象：重启桌面应用/服务后，在之前的会话里发消息，服务端其实收到了并已调用模型（`structured.log` 里有 `assistant_message complete`，费用/token 也在涨），但界面上看不到新回复。
- 原因（已修复）：内置 CLI 桥接此前按进程内计数器生成 `message_id`（`msg-1`、`msg-2`…），会话被重拉/服务重启后计数器归零，新一轮回复的 `message_id` 与重启前旧消息撞车；前端按 `message_id` 分组渲染，新回复被并进旧气泡或被当作重复丢弃。
- 修复：`tools/mock-cli/index.mjs` 的 `message_id` 改为带进程随机 nonce（`msg-<6hex>-<n>`，同事件 id 的做法），跨进程全局唯一；新增单测断言两个桥接进程的首条回复 `message_id` 不同。
- 处理：关闭应用窗口重新打开使新代码生效；此后新会话/新回合正常。已在旧会话里发生撞车的两条历史记录仍会显示在旧位置（数据本身没丢），想要干净的历史请新建会话；如需就地修复旧会话的 `structured.log` / `session.db` 里的 `message_id` 可联系维护者（会改动会话数据文件，需备份后操作）。

## 会话费用为什么显示 $0.00 / 费用如何计算

- 费用来源：会话记录里的 `cost_usd` 来自 CLI 在 OSC 9999 帧中上报的 `cost=`（sessionDae CLI 在自身的 cost-tracker 里按内置价目表计算）。
- 模型网关的 usage 只有 token 数（`input_tokens` / `cache_read_input_tokens` / `cache_creation_input_tokens` / `output_tokens`），没有费用字段。
- 项目自有 CLI（`cli/`）按 `cli/pricing.json` 的价目表（USD / 百万 token，可编辑；或环境变量 `SESSIONDAE_PRICING` / `MOCK_CLI_PRICING` 传 JSON 覆盖）换算费用；内置桥接 `tools/mock-cli` 实时模式按 `tools/mock-cli/pricing.json` 换算费用：
  `cost = (input × input_per_mtok + cache_read × cache_read_per_mtok + cache_creation × cache_creation_per_mtok + output × output_per_mtok) / 1e6`；
  同时把 `cr/cc/it/ot` 真实用量写入 OSC 9999（上下文占比与缓存命中率据此更新）。
- 为什么看起来是 0：DeepSeek 等低价模型单轮费用常在 1e-5 ~ 1e-4 美元量级（例如一次短回复约 $0.000016）。界面若按 2 位小数显示会把非零费用四舍五入成 `$0.00`；当前采用自适应精度：`0 < cost < 0.001` 时显示 6 位小数（如 `$0.000016`），其余仍按原格式（`cost=0` 时仍是 `$0.00`）。费用随会话累计增长，达到分位后按 2 位小数显示。
- 离线演示模式（`MOCK_CLI_LIVE=0`）没有真实用量，仅按轮次加占位费用（约 $0.00012/轮，显示为 `$0.000120`）。
- 自定义单价：编辑 `cli/pricing.json`（或回退桥接的 `tools/mock-cli/pricing.json`；`default` 与 `models.<模型 id>` 的四个 `*_per_mtok` 字段）后重启服务/新会话生效；或在 `.env` 加 `SESSIONDAE_PRICING={"models":{"deepseek-v4-flash":{"input_per_mtok":0.28,"cache_read_per_mtok":0.028,"cache_creation_per_mtok":0.28,"output_per_mtok":0.42}}}`。

## 会话显示「此会话为早期格式(gen-0) 暂无结构化内容可渲染」

- 含义：该会话创建时 CLI 能力探测（`--version`）未判定为支持气泡渲染（>= 2.1.87），或它是导入的历史/旧版本会话——记录上缺少 `ui_generation: "bubble"` / `storage_gen: "structured"` 戳（该戳只在创建时写入，不会回填）。
- 此前 Windows 桌面模式下探测 .cmd 包装器会因 spawn 参数组合丢输出（日志 `sessionDae probe failed: no version output`），导致新会话全部被盖成 gen-0；已修复（`services/cli-capability.mjs`：.cmd 经 cmd.exe 非 detached 启动）。
- 处理：关闭应用窗口重新打开（或重启服务）让新代码生效 → 新建的会话即为气泡格式。已存在的 gen-0 会话无法就地转换（项目自有 CLI / 内置桥接 CLI 的会话没有 Claude CLI transcript 可供合成），建议删除后重建。
- 「重试转换(免费,不消耗 token)」只会对存在 CLI 会话记录的 gen-0 会话做日志合成；空会话 / 项目自有 CLI / 内置桥接 CLI 会话没有可合成来源，会保持原样。

## 回复显示「Mock CLI 回复：…」（离线演示模式）

- 说明当前会话由离线演示模式的内置桥接 `tools/mock-cli` 产生（未调用真实模型），通常是因为设置了 `SESSIONDAE_USE_MOCK_CLI=1` 且 `MOCK_CLI_LIVE=0`（或直接运行 `node server/index.mjs` 时未开启实时模式）。
- 默认主 CLI 是项目自有 CLI `cli/`，回复来自自有 `.sedae-config.yaml` 配置的模型网关，不会出现该演示文本；`scripts/start.mjs` / `scripts/dev.mjs` / 桌面壳在回退 mock-cli 时默认设置 `MOCK_CLI_LIVE=1`。
- 模型调用失败会直接显示在气泡里（如 `⚠️ 调用模型失败：HTTP 401：…`），检查 key / 网关地址 / 网络即可。

## 会话如何真实读写本地文件 / 执行终端命令

- 项目自有 CLI（`cli/src/tools/`）内置本地工具：模型可调用 `Bash`（Windows 上经 Git Bash 执行）、`Read`、`Write`、`Edit`、`Glob`、`Grep`，配置 MCP（`--mcp-config`）时还可调用 `mcp__<server>__<tool>`；工具在**会话工作目录**（即创建会话时选择的文件夹）内执行，调用过程以工具卡片显示在气泡里。回退到内置桥接 `tools/mock-cli` 时有同样一套基础工具（`tools/mock-cli/agent-tools.mjs`）。
- 技能（`~/.sessionDae/skills/<name>/SKILL.md`，`SESSIONDAE_SKILLS_DIR` 可覆盖）通过 `Skill` 工具按需加载：system prompt 只放技能名与描述，模型匹配任务时调用 `Skill` 获取完整正文与技能目录。
- 这正是「模型真的修改了文件 / 跑了命令」与「模型只是编造输出」的区别：如果回复里没有对应的工具卡片，说明模型没有调用工具（可提示它「用工具检查」）；工具执行报错会以 `<tool_use_error>…</tool_use_error>` 标记为失败卡片。
- btw 会话（side chat，`--permission-mode default`）为只读模式：只允许 Read / Glob / Grep / Skill 与白名单内的只读 Bash 命令；主会话默认 `--dangerously-skip-permissions`，工具权限与当前用户一致，请只对信任的项目使用。
- 离线演示模式（`MOCK_CLI_LIVE=0`）不会调用模型，也不会执行任何工具。

## 智能伙伴（Standby）不回复 / 创建伙伴 403 / MCP 工具不可用

- **入口与流程**：左侧栏顶部图标排里的气泡按钮（`BuddyBtnView`，悬停提示「显示智能伙伴」）打开面板；服务端已开启（日志 `[server] Standby: enabled …`）且还没有伙伴时，面板显示「创建你的智能伙伴」向导（名称、模型、Effort）。创建成功后当前浏览器自动拿到 owner token 完成配对，之后在底部输入框提请求（Enter 发送）。
- **重启电脑 / 配对令牌**：配对令牌不需要每次重启重新生成——服务端只存哈希（`~/.sessionDae/standby/<伙伴名>/owner-token.sha256`），浏览器把令牌保存在 Edge 应用 profile 的 localStorage（`sessionDae-standby-owner-token:local:<伙伴名>`），端口也固定复用（`~/.sessionDae/desktop-port`），重启后前后端都还在，直接可用。
- **自动配对**：即使浏览器里的配对丢失或失效（清了站点数据、换了端口/浏览器、令牌被重置），打开智能伙伴时页面也会自动调用 `POST /api/standby/<伙伴名>/auto-pair`，由服务端签发一枚新主人令牌并写入 localStorage，无需手动运行 `standby-cli pair`。该接口只对本机回环 + 本地模式（`local` 或 `local-open` 登录门）开放，远程/跨站请求返回 403。手动 `node server/standby-cli.mjs pair --agent <伙伴名>` 仅用于远程浏览器，或需要主动让所有旧令牌失效时。
- **为什么必须用支持无头协议的 CLI**：智能伙伴每次「醒来」由服务端另起一个无头进程处理请求：`sessionDae -p --verbose --output-format stream-json --json-schema … --mcp-config … --allowedTools …`（coordinator，`server/services/standby-coordinator.mjs`），并伴随 digest / extract / consolidate 记忆整理调用。它们说的是 Claude Code 的无头协议；项目自有 CLI `cli/` 已实现该协议（stdin 提示词、`--system-prompt-file`、`--tools ""`、`--mcp-config`、`--allowedTools`、`--json-schema`/`StructuredOutput`、`--include-partial-messages`/`stream_event`），而内置桥接 `tools/mock-cli` 只实现交互式通道（`-p` 只打印离线占位文本），不能用它跑唤醒。
- **CLI 解析顺序**（`server/config.mjs` 的 `standby_cli_path` → `server/services/standby-loader.mjs` 的 `PickStandbyCliPath_`）：
  1. `SESSIONDAE_STANDBY_CLI_PATH` 显式指定（可指向项目自有 CLI，如 `cli/sessiondae.cmd`）；
  2. 主 CLI 是项目自有 CLI 时直接使用项目自有 CLI（已实现无头协议，不再依赖官方 Claude Code CLI）；
  3. 主 CLI 是 `mock-cli` 且本地模式时，自动在 `PATH` 上发现官方 Claude Code CLI（Windows 优先 `node_modules/@anthropic-ai/claude-code/bin/claude.exe`，其次 `claude.exe` / `claude.cmd`；POSIX 找 `claude`），找不到再回落到项目自有 CLI；
  4. 否则跟随主 CLI（其他显式 CLI / 内置桥接）。
  启动日志出现 `[server] Standby CLI: <path>（无头唤醒进程；主会话 CLI 仍为 <主 CLI>）` 即表示生效（主会话与无头进程同为自有 CLI 时不打印）。网关/密钥来自自有 `.sedae-config.yaml`（与主会话同一份），模型是创建伙伴时选的模型。
- **创建伙伴报 403** `creating an assistant needs the node owner's login…`：本地模式回环请求的登录门结论是 `local-open`，`CreatorOf_`（`server/routes/standby-api.mjs`）已把它视为本机主人。
- **日志出现 `mcp_servers: failed` / `CONNECTION_CLOSED`**：`server/standby-mcp.mjs` 必须能被 `node` 直接执行——第 1 行必须是 `#!/usr/bin/env node`，头注释只能放在 shebang 之后。
- **排查一次唤醒**：`~/.sessionDae/standby/<伙伴名>/wakes/<wake-id>/` 下有 `system-prompt.md`、`mcp-config.json`、`staged-actions.jsonl`、`stream.jsonl`；`stream.jsonl` 最后一条 `{"type":"result",…}` 的 `structured_output` 是摘要，`is_error: true` 或缺失说明没有成功收尾。`GET /api/standby/<伙伴名>/requests/<id>` 的 `thread` 里能看到 `coordinator_reply`。
- **已知边界**：长任务（工作项）的步骤执行仍使用主 CLI（`ctx.config.cli_path`），不是 `standby_cli_path`；只有唤醒 / 记忆整理走真实 CLI。

## 模型列表为空 / 网关不可达

- 现象：模型下拉框显示的是配置里的模型名，或「未配置模型字段」。
- 说明：本地模式优先请求 `{base_url}/v1/models`；不可达/404/空时回退为由 `.sedae-config.yaml` 的 `models` / `model` 字段合成的列表（`source: "local-config"`）。面板显示来源。
- 401/403：检查 `.sedae-config.yaml` 的 `api_key` 是否正确；面板会提示 `token_invalid` 但仍列回退模型。

## token 失效 / 登录门 401

- 本地模式默认 loopback 放行（`SESSIONDAE_LOCAL_OPEN=1`）。若设置为 `0`，本机浏览器需要 `~/.sessionDae/local-token`（可用 `http://127.0.0.1:<port>/?local_token=<token>` 一次性交换为 cookie，或发 `x-sessiondae-local-token` 头）。
- token 文件损坏/不可读会 fail-closed（一律 401）；轮换 = 删除 `~/.sessionDae/local-token` 后重启。
- 非 loopback（局域网）访问始终需要有效凭证（本地模式下不提供远程登录，请保持绑定 `127.0.0.1`）。

## Edge 缺失 / 桌面窗口问题

- 现象：启动器提示回退默认浏览器。
- 处理：安装 Microsoft Edge（或设置 `SESSIONDAE_DESKTOP_BROWSER` 指向 Chrome/Edge 可执行文件）。回退模式下服务保持运行，需手动结束进程或 Ctrl+C。
- 单实例：重复启动会复用已有实例并再开窗口；锁文件位于 `~/.sessionDae/desktop-launcher.lock`（异常残留时删掉即可）。
- 桌面壳日志：`sessionDae/logs/server.out.log`、`server.err.log`、`desktop` 的退出码记录；启动失败会打开 `desktop/error.html` 显示日志路径。

## 前端页面空白 / 资源 404

- 确认已执行 `node scripts/build.mjs`，且 `client/dist/index.html` 存在；`SESSIONDAE_CLIENT_DIST` 指向它。
- `/api/standby` 404 属正常：未启用 Standby（`SESSIONDAE_STANDBY=1`）时该路由不注册，界面会自动隐藏相关功能。
- 桌宠图片若 404：确认 `client/public/assets/` 下的 PNG 存在后重新执行 `node scripts/build.mjs`。

## 热更新不生效

- 监听的是自有 `.sedae-config.yaml` 的**所在目录**（覆盖原子替换）；写入后约 0.3~0.5s 生效（awaitWriteFinish 200ms + 防抖 150ms）；若写入的 YAML/JSON 无效会被忽略（保留旧配置）并在 500ms 后重试一次。
- 检查服务日志中 `[local-config] reloaded: ...` 行；面板也会在收到 `local-config-changed` 后自动刷新。
- 已存在的会话不会被重启，**新会话**使用新配置（或切换模型后重启的会话）。

## Windows 下 `fsync EPERM` 日志

- `[session-store] dir fsync failed (non-fatal): EPERM` 在 Windows 上可能出现（目录句柄 fsync 不受支持），非致命，可忽略。

## 其他日志位置

- 服务标准输出/错误：终端或 `logs/`（`scripts/start.mjs` 前台输出；桌面壳写入 `sessionDae/logs/`）。
- 事件循环停顿：日志中 `[loop-stall]`；滚轮异常：`~/.sessionDae/wheel-debug.log`。
