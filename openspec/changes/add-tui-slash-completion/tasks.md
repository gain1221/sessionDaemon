# Tasks

## 1. 候选计算模块

- [x] 1.1 新增 `cli/src/ui/suggestions.mjs`：导出 `SLASH_COMMANDS_`（13 条内置命令：name/args/description）、`CommandSuggestions_(text)`（分层打分：精确名 > 前缀名 > 包含名 > 子序列 > 描述包含，同层按名称长度/字母序；带空白或非 `/` 开头返回空；空查询 `/help` 置顶、其余字母序）、`GhostSuffix_(items, query)` 与 `CompleteCommandText_(name)`（返回 `/name `）；验证：`node --test cli/__tests__/suggestions.test.mjs` 通过
- [x] 1.2 新增 `cli/__tests__/suggestions.test.mjs`，覆盖 spec 场景：`/eff` → `/effort`、`/com` → `/compact`、`/c` → `/cost`/`/clear`/`/compact`、`/EFF` 大小写不敏感、`/历史` 描述匹配、`/effort high` 无候选、`hello` 无候选、`/` 返回 13 条且首项 `/help`、ghost 后缀（`/eff` → `ort`、`/le` 无 ghost）、`CompleteCommandText_` 结果；验证：`node --test cli/__tests__/suggestions.test.mjs` 全部通过

## 2. TUI 状态、渲染与键位

- [x] 2.1 在 `cli/src/app/interactive.mjs` 增加补全状态与辅助函数：`suggestion_index`、`suggestions_dismissed_for`、`CurrentSuggestions_()`（空闲时由 `line_chars` 实时推导候选与 ghost，并夹紧选中下标）、`TouchInput_()`（清 dismissed 并重置下标）、`AcceptSuggestion_(item)`，并在所有输入变更点调用 `TouchInput_()`（文本插入、退格、删除、Ctrl+U/K/W、`ResetInput_`）；历史回显时把 `suggestions_dismissed_for` 设为当前文本以抑制候选；验证：`node --test cli/__tests__/modes.test.mjs cli/__tests__/args-input-session.test.mjs` 现有用例通过
- [x] 2.2 在 `RenderLive_`/辅助函数实现补全渲染：输入行尾暗色 ghost 后缀（仅行尾且首项前缀匹配，按可用宽度 `SliceByWidth_` 截断）、输入框下边框与 footer 之间的候选列表（最多 6 条、选中行 `❯` 指针 + `PikachuBold_`/`PikachuSoft_` 高亮、未选中暗色、命令列按可见项宽度对齐、说明截断、滚动窗口跟随选中项并显示「还有 N 项」、操作提示行 `Tab 补全 · ↑/↓ 选择 · Enter 运行 · Esc 关闭`）；验证：集成测试输出中 `/eff` 渲染出 `❯ /effort`（typed + ghost）与 `/effort [level]` 候选行
- [x] 2.3 在 `HandleIdleEvent_` 实现键位语义：Tab 应用选中候选为 `/name ` 不提交；Enter 在候选可见时以选中候选命令名执行（否则原 `SubmitLine_`）；↑/↓ 在候选间循环切换（候选不可见时仍为历史记录）；Esc 在候选可见时仅关闭并记录 `suggestions_dismissed_for`（不可见时仍清空输入）；运行中 `HandleRunningEvent_` 与权限对话框分支不接入补全；验证：`node --test cli/__tests__/tui-completion.test.mjs` 通过
- [x] 2.4 新增 `cli/__tests__/tui-completion.test.mjs`（伪模型网关 + 子进程管道 stdin/stdout）覆盖：`/eff` 出现 ghost 与候选 → Tab 补全为 `/effort ` 且不执行 → Enter 输出当前 effort；`/com` + Enter 执行 `/compact` 输出「消息太少，无需压缩。」；`/` + Enter 执行 `/help`；`/c` + ↓↓ + Enter 执行 `/compact`；Esc 关闭后 Enter 提交 `/eff` 提示未知命令；关闭后继续输入候选恢复；第二次 Esc 清空并 `Ctrl-D` 退出；普通文本提交不受影响；验证：`node --test cli/__tests__/tui-completion.test.mjs` 全部通过

## 3. 文档与收尾验证

- [x] 3.1 更新 `docs/cli.md` 交互模式小节：说明斜杠命令候选列表、ghost 后缀与 Tab/Enter/↑/↓/Esc 行为，以及不做 `@`/参数/mid-input 补全的限制；验证：文档描述与实现行为一致
- [x] 3.2 运行 `node scripts/test.mjs` 确认后端/CLI 测试、前端 `tsc --noEmit` 与 vitest 全部通过；运行 `openspec validate add-tui-slash-completion --strict` 通过

## Workflow follow-up

- 完成实现与验证后，经用户确认再归档 `add-tui-slash-completion` 变更。
- 归档前确认同目录下 `add-app-local-skills` 变更的状态（同样尚未归档）。
