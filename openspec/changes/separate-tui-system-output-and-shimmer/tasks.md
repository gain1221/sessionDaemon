# Tasks

## 1. 系统输出块与空行分隔

- [x] 1.1 在 `cli/src/app/interactive.mjs` 新增 `last_block_kind_` 块类型跟踪与 `PrintSystemBlock_(lines)`（首行 `Dim_("  ⎿  ") + Inactive_(行)`、续行 5 空格缩进、空行保留、非系统块后补空行、系统块间不补空行），并在 `BeginStreamingText_` / `WriteUserMessage_` / `WriteToolCallLine_` / `WriteToolResultLine_` / `PrintLine_` 更新块类型及系统块后的空行分隔；验证：`node --test cli/__tests__/modes.test.mjs cli/__tests__/tui-completion.test.mjs` 现有用例通过
- [x] 1.2 重构 `HandleSlashCommand_`：命令输出改为收集到局部 `out`（含 `/compact` 的 `onNotice`），以 `finally` 统一 `PrintSystemBlock_(out)`；`/clear` 清屏重绘 banner 后将块类型重置为初始状态；验证：`/help`、`/cost`、`/effort`、未知命令输出均经系统块渲染，且 `/clear`、`/exit` 行为不变
- [x] 1.3 新增集成测试 `cli/__tests__/tui-system-output.test.mjs`：模型回答（伪网关）后执行 `/effort` 断言出现空行 + `  ⎿  当前 effort：`（灰色样式）；连续 `/effort` 与 `/effort max` 两块之间无空行；`/help` 多行首行带分支符、后续行 5 空格缩进；Esc 关闭候选后回车 `/eff` 的未知命令为系统块；系统块后发送普通消息断言有空行分隔；验证：`node --test cli/__tests__/tui-system-output.test.mjs` 全部通过

## 2. 思考中淡黄色渐变 shimmer

- [x] 2.1 在 `cli/src/ui/claude-tui.mjs` 新增并导出 `InterpolateRgb_`、`Shimmer_(text, glimmer_index)`（半径 2 线性插值基色 pikachuSoft → 高光 pikachuShimmer，合并同色段，无颜色时返回纯文本）、`GlimmerIndex_(len, elapsed_ms)`（周期 len+20、步进 50ms、起点 -10）；在 `cli/__tests__/claude-tui.test.mjs` 增加单测覆盖插值、高光位置周期与越界、无前置图标、`NO_COLOR` 退化；验证：`node --test cli/__tests__/claude-tui.test.mjs` 通过
- [x] 2.2 修改 `BuildSpinnerLine_` 使用 `Shimmer_` 渲染「思考中…」/「正在执行 <Tool>…」（保持单空格前缀、无旋转符号、` · Ns` 不参与渐变），`StartSpinner_` 定时器改为 50ms；验证：新增/更新集成测试 `cli/__tests__/tui-shimmer.test.mjs`（伪网关延迟响应）断言等待期间输出多帧不同颜色序列且 `StripAnsi_` 后状态行以 ` 思考中…` 开头；`node --test cli/__tests__/tui-shimmer.test.mjs` 通过

## 3. 文档与收尾验证

- [x] 3.1 更新 `docs/cli.md` 交互模式小节：说明斜杠命令输出为独立系统块（空行分隔、`⎿` 前缀、灰色样式、多行对齐），以及「思考中…」的淡黄色渐变 shimmer（50ms 帧、无前置图标、`NO_COLOR` 纯文本）；验证：文档描述与实现行为一致
- [x] 3.2 运行 `node scripts/test.mjs` 确认后端/CLI 测试、前端 `tsc --noEmit` 与 vitest 全部通过；运行 `openspec validate separate-tui-system-output-and-shimmer --strict` 通过

## Workflow follow-up

- 完成实现与验证后，经用户确认再归档 `separate-tui-system-output-and-shimmer` 变更。
- 归档前确认同目录下 `add-tui-slash-completion`、`add-app-local-skills` 变更的状态（均尚未归档）。
