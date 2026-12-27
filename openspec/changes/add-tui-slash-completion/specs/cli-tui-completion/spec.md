# Spec Delta

## Purpose

为 sessionDae 自有 CLI 的交互式 TUI 提供 Claude Code 风格的斜杠命令补全：输入 `/` 开头的部分命令名时给出排序候选、内联 ghost 后缀与候选列表，并通过 Tab、Enter、方向键与 Esc 完成补全、运行、选择与关闭。

## ADDED Requirements

### Requirement: 斜杠命令候选匹配与排序
当输入以 `/` 开头且命令名部分尚未输入空格时，TUI SHALL 以内置斜杠命令清单（`/help`、`/clear`、`/model`、`/effort`、`/thinking`、`/permissions`、`/skills`、`/skill`、`/compact`、`/cost`、`/status`、`/exit`、`/quit`）为候选源，大小写不敏感地按「精确名 > 前缀名 > 包含名 > 子序列 > 描述包含」排序。输入含空白（如 `/effort high`）或非 `/` 开头时 MUST NOT 给出命令候选。空查询（仅 `/`）时 SHALL 显示全部命令且 `/help` 排在首位，其余按字母序。

#### Scenario: 前缀补全
- **WHEN** 用户输入 `/eff`
- **THEN** 候选中 `/effort` 排在首位并被选中

#### Scenario: 前缀补全 compact
- **WHEN** 用户输入 `/com`
- **THEN** 候选中 `/compact` 排在首位

#### Scenario: 同前缀候选按名称长度排序
- **WHEN** 用户输入 `/c`
- **THEN** 候选顺序为 `/cost`、`/clear`、`/compact`

#### Scenario: 大小写不敏感
- **WHEN** 用户输入 `/EFF`
- **THEN** 候选中包含 `/effort`

#### Scenario: 描述匹配
- **WHEN** 用户输入 `/历史`
- **THEN** 候选中包含 `/clear` 与 `/compact`

#### Scenario: 带参数时不提示命令
- **WHEN** 用户输入 `/effort high`
- **THEN** 不显示命令候选

#### Scenario: 非斜杠输入不提示
- **WHEN** 用户输入 `hello`
- **THEN** 不显示斜杠命令候选

#### Scenario: 空查询 /help 置顶
- **WHEN** 用户仅输入 `/`
- **THEN** 显示全部 13 条命令候选，首项为 `/help`

### Requirement: 内联 ghost 补全后缀
当候选列表可见、光标位于输入行尾、查询非空且首个候选名称以当前输入为前缀时，输入行 SHALL 在已输入文本之后以暗色显示候选名的剩余后缀（ghost 文本），光标仍停在已输入文本末尾；ghost 超出可用宽度时 MUST 截断而不换行。

#### Scenario: 显示 ghost 后缀
- **WHEN** 用户输入 `/eff`
- **THEN** 输入行显示 `/effort`，其中 `ort` 为暗色 ghost 文本，光标位于 `f` 之后

#### Scenario: 首项非前缀匹配不显示 ghost
- **WHEN** 用户输入 `/le`（仅子序列匹配到 `/clear`，非前缀）
- **THEN** 不显示 ghost 文本

#### Scenario: 光标不在行尾不显示 ghost
- **WHEN** 输入 `/eff` 后光标左移到输入中间
- **THEN** 候选列表保留但不显示 ghost 文本

### Requirement: 候选列表渲染
存在候选时，TUI SHALL 在输入框下边框与底部状态栏之间渲染候选列表：每行显示命令名（含参数提示）与说明，选中项以指针和高亮样式标示，其余项暗色显示，并附一行键盘操作提示。候选超过 6 条时 SHALL 只显示 6 条窗口，滚动跟随选中项，并在被隐藏的方向提示剩余条数。

#### Scenario: 渲染选中项与说明
- **WHEN** 用户输入 `/eff`
- **THEN** 列表行显示 `/effort [level]` 与说明，选中项带指针并高亮

#### Scenario: 超过 6 条时滚动窗口
- **WHEN** 用户仅输入 `/`
- **THEN** 列表只显示 6 条候选并提示下方还有 7 项；按下方向键后窗口随选中项滚动

### Requirement: Tab 补全
候选列表可见时按 Tab，TUI SHALL 把当前选中候选补全为 `/name `（命令名加一个尾随空格）写入输入框并关闭候选列表，且 MUST NOT 执行该命令。无候选时 Tab MUST 保持无副作用。

#### Scenario: Tab 补全 effort
- **WHEN** 用户输入 `/eff` 后按 Tab
- **THEN** 输入框内容变为 `/effort `，候选列表关闭，命令未执行

#### Scenario: Tab 补全 compact
- **WHEN** 用户输入 `/com` 后按 Tab
- **THEN** 输入框内容变为 `/compact `，候选列表关闭

#### Scenario: 无候选时 Tab 无副作用
- **WHEN** 用户输入 `hello` 后按 Tab
- **THEN** 输入内容保持 `hello` 且不产生其他副作用

### Requirement: Enter 运行选中候选
候选列表可见时按 Enter，TUI SHALL 以当前选中候选的命令名（`/name`）执行该斜杠命令（等价于补全后立即提交），MUST NOT 把不完整的原始输入当作未知命令提交。

#### Scenario: /com 回车执行 compact
- **WHEN** 用户输入 `/com` 后按 Enter
- **THEN** 执行 `/compact`，无历史时输出「消息太少，无需压缩。」

#### Scenario: /eff 回车执行 effort
- **WHEN** 用户输入 `/eff` 后按 Enter
- **THEN** 执行 `/effort` 并输出当前 effort 信息

#### Scenario: 空查询回车运行 help
- **WHEN** 用户仅输入 `/` 后按 Enter
- **THEN** 执行 `/help`，不执行其他命令

### Requirement: 方向键选择候选
候选列表可见时，↑/↓ SHALL 在候选中循环切换选中项，且 MUST NOT 触发历史记录导航；候选列表不可见时 MUST 保持原有历史记录上下翻行为。

#### Scenario: 向下切换选中项
- **WHEN** 用户输入 `/c` 后连续按两次 ↓
- **THEN** 选中项变为第三项 `/compact`

#### Scenario: 选中项循环
- **WHEN** 选中最后一项时按 ↓
- **THEN** 选中项回到第一项

#### Scenario: 无候选时保留历史行为
- **WHEN** 候选列表不可见且存在历史记录时按 ↑
- **THEN** 输入框回显上一条历史输入

### Requirement: Esc 关闭候选
候选列表可见时按 Esc，TUI SHALL 关闭候选列表并保留当前输入；同一输入下候选 MUST NOT 自动重新弹出，直到输入再次发生变化。候选不可见时 Esc SHALL 保持原有的清空输入行为。

#### Scenario: 首次 Esc 仅关闭候选
- **WHEN** 用户输入 `/eff` 看到候选后按 Esc
- **THEN** 候选列表与 ghost 关闭，输入框仍为 `/eff`

#### Scenario: 关闭后回车提交原始输入
- **WHEN** 候选被 Esc 关闭后直接按 Enter
- **THEN** 提交 `/eff` 并提示未知命令

#### Scenario: 输入变化后候选恢复
- **WHEN** 候选被关闭后继续输入字符（如变为 `/effo`）
- **THEN** 候选列表重新出现

#### Scenario: 再次 Esc 清空输入
- **WHEN** 候选列表已关闭时再按 Esc
- **THEN** 清空输入框内容

### Requirement: 非补全场景保持现状
权限对话框、回合运行中以及运行中输入缓冲状态 MUST NOT 显示或响应斜杠命令补全；没有候选时输入渲染、提交语义与 OSC 协议输出 SHALL 与改动前一致。

#### Scenario: 运行中不显示补全
- **WHEN** 回合运行中在运行输入行输入 `/eff`
- **THEN** 不显示候选列表或 ghost，提交行为仍走原有运行中指令处理

#### Scenario: 普通消息提交不受影响
- **WHEN** 用户输入普通文本（如 `你好`）后按 Enter
- **THEN** 提交内容与改动前一致
