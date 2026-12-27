# Proposal

## Why

sessionDae 自有 CLI 的交互式 TUI 目前不支持斜杠命令补全：输入 `/eff` 或 `/com` 必须完整敲出命令名，按 Tab 没有反应，也没有候选列表；与 Claude Code 的 TUI 体验差距明显，影响日常使用效率。需要抄 Claude Code 的补全交互，让用户打 `/eff` 就能补全为 `/effort`、打 `/com` 就能补全为 `/compact`。

## What Changes

- 新增斜杠命令补全候选计算（纯函数，`cli/src/ui/suggestions.mjs`）：输入以 `/` 开头且尚未输入空格时，按「精确匹配 > 前缀匹配 > 包含匹配 > 子序列匹配 > 描述匹配」排序内置斜杠命令（`/help`、`/clear`、`/model`、`/effort`、`/thinking`、`/permissions`、`/skills`、`/skill`、`/compact`、`/cost`、`/status`、`/exit`、`/quit`）；已带参数（如 `/effort high`）或非 `/` 开头时不给出命令候选。
- 输入区渲染候选列表：输入 `/eff` 时展示 `/effort` 等高亮候选项、参数提示与说明；光标在行尾且首个候选以当前输入为前缀时，用暗色内联 ghost 文本显示补全后缀（如 `/eff` 后显示 `ort`）。
- 键盘交互对齐 Claude Code：Tab 把选中候选项补全为 `/name `（带尾随空格）；Enter 在候选列表可见时补全并运行选中命令；↑/↓ 在候选列表中切换选中项（列表不可见时仍是历史记录）；Esc 先关闭当前输入的候选列表并保留输入，再按一次才清空输入。
- 输入变化（继续打字、删除、历史回显）会重新计算候选；Esc 关闭后同一输入不再自动弹出候选，直到输入再次变化。
- 空查询（仅输入 `/`）时 `/help` 置顶，避免 `/` + Enter 误触破坏性命令；其余候选按字母序排列。
- 不改变既有斜杠命令语义、OSC 协议输出与服务端交互；没有候选时输入行为与现状完全一致。

## Capabilities

### New Capabilities

- `cli-tui-completion`: 自有 CLI 交互模式下的斜杠命令补全，包括候选匹配与排序、ghost 补全后缀、候选列表渲染、Tab/Enter/↑/↓/Esc 键位行为与关闭规则

### Modified Capabilities

（无）

## Impact

- 新增 `cli/src/ui/suggestions.mjs`（候选计算纯函数）
- 修改 `cli/src/app/interactive.mjs`（补全状态、渲染与按键处理）
- 新增单测 `cli/__tests__/suggestions.test.mjs` 与交互集成测试 `cli/__tests__/tui-completion.test.mjs`
- 更新 `docs/cli.md` 的交互模式说明（补全键位与行为）
- 不影响服务端、前端、OSC 协议与无头 `-p` 模式
