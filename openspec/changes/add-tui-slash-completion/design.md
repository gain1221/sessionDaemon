# Design

## Context

- 动机与范围见 proposal.md；行为契约见 `specs/cli-tui-completion/spec.md`。
- 自有 CLI 的交互模式实现在 `cli/src/app/interactive.mjs`：输入是自绘行编辑器（`line_chars` 字符数组 + `cursor` 下标），空闲时通过 `LayoutInput_` 排版折行并在 `LiveDraw_` 维护的单一 live 区域里增量重绘（上横线、输入行、下横线、footer 状态栏）。目前 `tab` 事件是空操作，没有候选列表与补全。
- 原始按键由 `cli/src/ui/input.mjs` 解析为语义事件（`tab`、`up`、`down`、`escape`、`submit`、`text` 等）；Shift+Tab 已是独立事件 `shift-tab`，与本变更无冲突。
- 终端宽度与宽字符通过 `LayoutInput_` / `VisualWidth_` / `TruncateByWidth_` 处理；配色与样式 helper 在 `cli/src/ui/claude-tui.mjs`（`PikachuBold_`、`PikachuSoft_`、`Inactive_`、`Subtle_`、`Dim_` 等）。
- 参考实现：`C:\Code\freecode-source\claude-code-cli-master` 中的 `utils/suggestions/commandSuggestions.ts`、`hooks/useTypeahead.tsx`、`keybindings/defaultBindings.ts`（Autocomplete 上下文：tab=accept、escape=dismiss、up=previous、down=next；Enter 应用并执行无参命令）。

## Goals / Non-Goals

**Goals:**
- 候选计算与排序做成无依赖纯函数，可脱离 PTY 单测。
- 复用现有 live 区域的增量渲染，不引入 alternate screen / 第三方 TUI 库。
- 键位语义与 Claude Code 的 Autocomplete 上下文一致（Tab、Enter、↑/↓、Esc）。

**Non-Goals:**
- 不做 `@` 文件路径补全、`#` 通道补全、mid-input（行中 `/com`）补全与 shell 历史补全。
- 不做参数值补全（如 `/effort <TAB>` 补全档位）与技能名候选。
- 不做候选使用频率排序、别名的持久化记忆。
- 不改动运行中指令缓冲区（running_command_buffer）的输入体验。

## Decisions

### 1. 候选计算独立成纯函数模块 `cli/src/ui/suggestions.mjs`

- 导出 `SLASH_COMMANDS_`（命令清单：name/args/description）、`CommandSuggestions_(text)`（已排序候选）、`GhostSuffix_(items, query)`、`CompleteCommandText_(name)`。
- 打分分层：`精确名(0) < 前缀名(10+剩余长度) < 包含名(100+位置) < 子序列名(200+跳字符数) < 描述包含(300+位置)`，同分按名称字母序。前缀匹配层内名称更短者优先（`/c` → `/cost`、`/clear`、`/compact`），与 Claude 的「前缀匹配优先短名」一致。
- 不使用 Claude 的 Fuse.js：内置命令只有 13 条，零依赖的分层打分已覆盖前缀/包含/子序列/描述匹配；备选方案是在 `interactive.mjs` 内联实现，但因无法独立单测而否决。
- 输入带空白（已进入参数部分）或非 `/` 开头直接返回空候选，与 Claude 的 `hasCommandArgs` 语义一致。

### 2. 空查询 `/` 时 `/help` 置顶

- 查询为空时返回全部命令，`/help` 置顶，其余按字母序。原因：候选首项默认被选中，Enter 会运行首项；若纯字母序，`/` + Enter 会运行 `/clear` 这类破坏性命令。
- 备选：空查询时不选中任何项（`selectedSuggestion = -1`）——会偏离 Claude 的「首项默认选中、Tab 直接补全首项」习惯，否决。

### 3. 行首斜杠命令也渲染内联 ghost 后缀

- Claude 只对行中 `/com` 给 ghost 文本、行首靠列表高亮；本实现为满足「打 `/eff` 就补齐 `effort`」的直观反馈，对行首补全同样在输入行尾渲染暗色 ghost（`/eff` + 暗色 `ort`），光标仍停在已输入文本后。
- ghost 仅在「候选可见 + 光标位于输入行尾 + 查询非空 + 首项名称以查询为前缀」时显示；按可用宽度用 `SliceByWidth_` 截断，不折行、不改变光标列计算。
- 备选：仅列表高亮不做 ghost——用户看到的「补齐」反馈弱，否决。

### 4. 键位语义对齐 Claude 的 Autocomplete 上下文

- **Tab**：应用选中候选为 `/name `（带尾随空格）并关闭手选列表，不提交。尾随空格的写法与 Claude `formatCommand` 一致，且天然使候选条件（无空白）失效。
- **Enter**：候选可见时以选中候选的命令名执行（`/name`），不把 `/eff` 当未知命令；因为带参数命令（`/model`、`/effort`、`/thinking`、`/permissions`、`/skill`）无参调用只打印当前值/用法，执行是安全的。候选不可见时保持原提交路径。
- **↑/↓**：候选可见时循环切换 `suggestion_index`；不可见时回落到历史记录逻辑。
- **Esc**：候选可见时先记录 `suggestions_dismissed_for = 当前输入文本` 并只关闭候选（保留输入）；再次 Esc 才走原有清空输入。候选被关闭后同一输入按 Enter 提交原始文本（如 `/eff` → 未知命令）。
- 备选：Enter 只补全不提交——与 Claude 行为不一致且多一次按键，否决；Tab 补全后立即执行——与 Claude 的「Tab 不执行、Enter 执行」分工不符，否决。

### 5. 状态模型：候选由输入实时推导，只保留两个显式状态

- 新增 `suggestion_index`（选中下标）与 `suggestions_dismissed_for`（Esc 关闭时的输入文本）。候选列表、ghost 都在渲染/按键时由 `line_chars` 现场计算，不缓存候选数组，避免输入与候选不同步。
- 所有输入变更点（文本插入、退格、删除、Ctrl+U/K/W、历史回显、ResetInput_）统一调用 `TouchInput_()`：清空 dismissed 标记并把选中下标重置为 0；历史回显时额外把 `suggestions_dismissed_for` 设为当前文本以暂时抑制候选（对齐 Claude 的 `suppressSuggestions` 在历史浏览时生效）。
- 光标左右移动不重置选中下标，仅使 ghost 因「不在行尾」自然消失。

### 6. 候选列表渲染并入现有 live 区域

- 渲染位置：输入框下边框与 footer 之间，各行为：最多 6 条候选（选中行 `❯ /name args` 浅黄加粗 + 说明，未选中行暗色）、必要时上下「还有 N 项」提示、以及一行操作提示 `Tab 补全 · ↑/↓ 选择 · Enter 运行 · Esc 关闭`。
- 超过 6 条时按选中下标计算滚动窗口起点（尽量居中），保证选中项始终可见；命令列按可见项最大显示宽度对齐，说明按剩余宽度截断。
- 选中项额外带 `❯` 指针前缀，保证 `NO_COLOR` 下仍可辨识选中项。
- 复用 `LiveDraw_`：行数变化（候选出现/消失、窗口滚动导致提示行增减）触发整帧重绘；仅选中项变化时走增量行改写，不整屏闪烁。
- 备选：独立 overlay / alternate screen——现有 TUI 是零依赖 ANSI 非全屏重绘架构，引入全屏模式会破坏与服务端 PTY/OSC 解析的配合，否决。

## Risks / Trade-offs

- [候选列表增删行时 live 区域高度变化可能引起重绘闪烁] → 行数变化只在候选出现/消失/滚动窗口越界时发生，复用现有 `LiveDraw_` 整帧路径；选中项切换走增量路径。
- [Enter 在候选可见时的行为变化（原为提交未知命令）] → 与 Claude Code 一致；`/` 空查询置顶 `/help` 规避误触破坏性命令，列表与提示行可见降低意外。
- [宽字符、窄终端下候选列错位] → 名称/说明/ghost 均按 `CharWidth_` / `VisualWidth_` 计算宽度并截断，复用现有宽度工具。
- [运行中状态漏掉补全路径] → `CurrentSuggestions_` 只在空闲渲染与空闲按键分支使用；运行中走 `HandleRunningEvent_`，无补全入口，由测试覆盖。

## Migration Plan

- 纯 CLI 交互层功能，无数据迁移与兼容性影响。
- 回滚：还原 `cli/src/app/interactive.mjs` 的输入/渲染改动并移除 `cli/src/ui/suggestions.mjs` 与新增测试即可。
- 文档：更新 `docs/cli.md` 交互模式小节，说明 Tab/Enter/↑/↓/Esc 的补全行为。
