# Proposal

## Why

自有 CLI 的交互式 TUI 里有两处观感问题：模型回答文字与系统文字（`/effort`、`/model` 等斜杠命令的输出）紧贴在一起且样式相同，看起来像模型回答的一部分；等待模型响应时的「思考中…」是静态灰字，显得平淡，需要像 Claude Code 一样的淡黄色渐变动效（但不要 Claude 前面的旋转符号/图标）。

## What Changes

- 斜杠命令输出统一改为「系统输出块」：与模型回答、用户消息块之间留空行分隔；首行以暗色 `⎿` 分支符引导并整体使用灰色样式，多行内容按 5 列缩进对齐（仅首行带分支符）；连续的系统块之间不重复插入空行。
- 模型回答 / 用户消息块开始前若上一块是系统输出块，也补一个空行，保证系统文字不会和模型文字挨在一起。
- 「思考中…」与「正在执行 <Tool>…」状态行改为 Claude Code 式淡黄色 shimmer 渐变：高光带每 50ms 移动一列，周期为文本宽度 + 20（两端各 10 列屏幕外停顿），高光带内按距离在柔和浅黄与高光浅黄之间插值；文本前不显示 Claude 的旋转符号/图标；`NO_COLOR` 时退化为纯文本。
- 不改变模型文本内容、斜杠命令语义与 OSC 协议（不新增结构化事件）；仅影响终端 TUI 渲染。

## Capabilities

### New Capabilities

- `cli-tui-system-output`: 终端 TUI 中系统输出块（斜杠命令结果）的样式与空行分隔规则，以及其与模型回答、用户消息块之间的块级分隔
- `cli-tui-thinking-indicator`: 终端 TUI 等待模型/工具执行时状态行（「思考中…」「正在执行 <Tool>…」）的淡黄色渐变 shimmer 动效、无前置符号与无颜色退化规则

### Modified Capabilities

（无）

## Impact

- 修改 `cli/src/ui/claude-tui.mjs`（新增 shimmer 颜色插值与扫光位置纯函数）
- 修改 `cli/src/app/interactive.mjs`（`PrintSystemBlock_`、块类型跟踪、`BuildSpinnerLine_` 与 50ms 定时器、`HandleSlashCommand_` 输出收集）
- 新增/更新单测 `cli/__tests__/claude-tui.test.mjs` 与集成测试 `cli/__tests__/tui-system-output.test.mjs`、`cli/__tests__/tui-shimmer.test.mjs`
- 更新 `docs/cli.md` 交互模式说明
- 不影响服务端、前端、无头 `-p` 模式与 OSC 协议
