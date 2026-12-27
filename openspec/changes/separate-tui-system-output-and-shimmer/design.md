# Design

## Context

- 动机与范围见 proposal.md；行为契约见 `specs/cli-tui-system-output/spec.md` 与 `specs/cli-tui-thinking-indicator/spec.md`。
- 交互式 TUI 在 `cli/src/app/interactive.mjs`：模型回答由 `BeginStreamingText_` / `WriteStreamDelta_` / `EndStreamingText_` 直接写入终端（以 `● ` 引导），工具调用与结果由 `WriteToolCallLine_` / `WriteToolResultLine_` 写入；斜杠命令输出目前全部走 `PrintLine_` 逐行打印纯文本，没有前缀、颜色与分隔。
- 等待状态由 `BuildSpinnerLine_` 返回单行文本（` 思考中…` 或 ` 正在执行 X…`，超过 3 秒附 ` · Ns`），`StartSpinner_` 以 500ms 定时器触发 `RenderLive_`，`LiveDraw_` 只重写变化的行。
- 颜色/样式 helper 在 `cli/src/ui/claude-tui.mjs`：`TUI_COLORS` 已有浅黄色 `pikachu`(255,228,102) / `pikachuShimmer`(255,246,196) / `pikachuSoft`(234,210,134)，`COLOR_ENABLED` 由 `NO_COLOR`/`FORCE_COLOR` 决定。
- Claude Code 参考实现：`components/Spinner/useShimmerAnimation.ts`（requesting 模式 50ms 帧、周期 = 文本宽度 + 20、起点 -10）与 `GlimmerMessage.tsx`（高光 ±1 列使用 shimmer 色）。

## Goals / Non-Goals

**Goals:**
- 系统输出与模型输出在 TUI 中一眼可区分（空行 + `⎿` 分支符 + 灰色样式），连续系统块不产生多余空白。
- 「思考中…」具备 Claude Code 式淡黄色渐变 shimmer，且无前置图标。
- shimmer 的颜色插值与高光位置为纯函数，可单测；无颜色环境零行为回退。

**Non-Goals:**
- 不新增 OSC 9997 `system` / `local_command` 结构化事件（气泡 UI 的本地命令卡片留作后续变更）。
- 不改变斜杠命令语义、不改变模型回答/工具调用/通知（`onNotice`、重试、中断）已有的样式。
- 不做 Claude 的旋转符号帧动画（用户明确不要前置图标）。

## Decisions

### 1. 系统输出块：`PrintSystemBlock_(lines)` + 块类型跟踪

- 新增 `let last_block_kind_ = ""`（取值 `""` / `"assistant"` / `"user"` / `"system"` / `"other"`），在 `BeginStreamingText_`、`WriteUserMessage_`、`WriteToolCallLine_`/`WriteToolResultLine_`、`PrintLine_`、`PrintSystemBlock_` 中更新。
- `PrintSystemBlock_(lines)`：结束流式文本 → 清 live 区 → 若上一块不是 `""`/`"system"` 则先输出一个空行 → 逐行输出：首个非空行用 `Dim_("  ⎿  ") + Inactive_(line)`，后续行用 `"     " + Inactive_(line)`；输出内空行保留为空行 → 设 `last_block_kind_ = "system"` → 恢复 live 区。
- 模型回答开始（`BeginStreamingText_`）前若 `last_block_kind_` 为 `"system"` 或 `"other"` 且当前在行首，先补一个空行；`WriteUserMessage_` 前若上一块是 `"system"` 或 `"other"` 也先补空行（用户消息块本身带上下边框与结尾空行）。
- 备选：只给 `PrintLine_` 加前缀不跟踪块类型——无法判断何时需要空行，连续系统块之间会多出空行，否决。

### 2. `HandleSlashCommand_` 改为收集输出再统一 flush

- `HandleSlashCommand_` 内建 `const out = []` 与 `const emit = (s) => out.push(String(s ?? ""))`，所有 `PrintLine_` 调用替换为 `emit(...)`；函数以 `try { ... } finally { PrintSystemBlock_(out); }` 包裹，保证每个 `return` 分支（含未知命令、无效参数、/compact 异步 `onNotice`）都统一走系统块。
- `/clear` 在清屏并重绘 banner 后向 `out` 推入「已清空对话历史。」并把 `last_block_kind_` 重置为 `""`（banner 视为屏幕顶部头部）；`/exit`/`/quit` 直接退出进程，finally 不产生输出。
- 备选：给 `PrintLine_` 加 `system: true` 选项——命令多行输出会被拆成多个块且无法保证首行 `⎿`，否决。

### 3. shimmer：`claude-tui.mjs` 导出 `InterpolateRgb_`、`Shimmer_`、`GlimmerIndex_`

- 颜色：基色 `pikachuSoft`(234,210,134)，高光 `pikachuShimmer`(255,246,196)，半径 2 列线性插值：`t = max(0, 1 - |i - glimmer| / 2)`，按字符索引（`Array.from` 处理中文字符）插值 RGB 并合并相邻同色输出，末尾 `\x1b[0m`。颜色从柔和浅黄到近白浅黄，符合「淡黄色渐变」。
- 高光位置（对齐 Claude 的 requesting 模式）：`cycle = len + 20`，`step = floor(elapsed_ms / 50)`，`glimmer = (step % cycle) - 10`，两端 10 列在屏幕外形成停顿。
- `BuildSpinnerLine_` 使用 `Shimmer_(label, GlimmerIndex_(len, elapsed_ms))` + 原有 ` · Ns` 计时；无前置图标，保留单空格前缀。
- 备选：使用 Claude 的 3 列硬切换（±1 列直接换色）——用户要「渐变」，用半径 2 线性插值更平滑；备选逐帧拼 ANSI 字符串——可接受且与零依赖架构一致。

### 4. 状态行刷新频率：500ms → 50ms

- `StartSpinner_` 定时器间隔改为 50ms（Claude requesting 模式 50ms 帧），仅当 `running && !stream_active` 时触发 `RenderLive_`；`LiveDraw_` 的 diff 渲染保证只有变化行被写出；`## 非颜色环境` 下各帧文本相同，diff 无输出（仅秒数变化时刷新）。
- 备选：用 `setTimeout` 自调度对齐帧——无必要，`setInterval(50)` 足够；服务端 PTY 解析单行 ~40B/帧、20fps 负载可忽略。

## Risks / Trade-offs

- [50ms 动画在长时间等待时增加 PTY 写入量] → 每帧仅重写一行（约 40–80 字节），`LiveDraw_` 增量路径；测试与现有 PTY 解析器可承受。
- [块类型跟踪遗漏导致多余/缺少空行] → 所有写终端内容的入口统一更新 `last_block_kind_`，集成测试覆盖「模型→系统」「系统→系统」「系统→用户→模型」「启动→系统」组合。
- [NO_COLOR 下 `Shimmer_` 返回纯文本，帧不变] → `LiveDraw_` 比较字符串相等直接返回；不产生闪烁。
- [`PrintSystemBlock_` 期间 `HandleSlashCommand_` 的异步回调（`/compact`）可能穿插通知] → `out` 收集后一次性 flush，`onNotice` 只入队不直接打印。

## Migration Plan

- 纯 CLI 渲染层改动，无数据迁移与协议兼容性影响。
- 回滚：还原 `interactive.mjs` 的输出/状态行改动并移除 `claude-tui.mjs` 新增 helper 与测试即可。
- 文档：更新 `docs/cli.md` 交互模式小节说明系统输出块与思考中渐变动效。
