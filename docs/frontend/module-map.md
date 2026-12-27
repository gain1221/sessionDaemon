# 前端模块地图（`client/src/modules/**`）

前端源码分两部分：

- **应用模块**（`src/modules/<功能域>/part-N.ts`）：按功能域拆分的业务实现；每个模块顶部有简短的职责说明。部分内部局部变量使用简短命名，对外导出与协议边界见 `src/protocol/*`、`src/store/*`。
- **手写基础模块**（见下表）：入口、协议类型、store 工厂、本地配置面板与样式。

## 基础模块

| 文件 | 说明 |
|---|---|
| `src/main.ts` | 入口：引入样式 `styles/index.css` 与入口模块 `modules/entry/part-1.ts` |
| `src/env.d.ts` | `?url` 资源导入类型声明 |
| `src/protocol/messages.ts` | WS 消息类型常量 `MSG`（与服务端 `protocol.mjs` 一致） |
| `src/protocol/types.ts` | 协议类型：认证 / 本地配置 / 结构化事件 / 会话等接口与判别联合 |
| `src/protocol/index.ts` | 协议模块出口 |
| `src/store/createStore.ts` | 类型化 store 工厂（`useSyncExternalStore` 订阅 + 选择器） |
| `src/features/auth/LocalConfigPanel.tsx` | 本地配置面板（自有 `.sedae-config.yaml` 概览 / 首次配置三种方式：读取 Claude 配置、读取 Codex 配置、手动填写 URL 和 API Key / 重新检测 / 更换配置方式 / 错误指引） |
| `src/features/auth/LocalConfigGate.tsx` | 本地模式配置缺失或无效时的全屏配置门 |
| `src/features/auth/LocalConfigLauncher.tsx` | 侧栏页脚的「本地配置」入口与弹层 |
| `src/features/teams/TeamLauncher.tsx` | 侧栏页脚的「团队」入口与 Agent Teams 管理弹层（创建团队表单、active 团队列表、查看团队分屏、更换 lead、解散；订阅 `team-*` WS 广播实时更新） |
| `src/styles/*.css` | 样式入口与按功能域拆分的 15 个样式文件 |
| `src/modules/vendor/marked.ts` | marked 适配层（Marked → MarkedClass，Tokenizer → MarkedLexer，diff → marked-diff） |
| `src/modules/vendor/marked-diff.ts` | 文本差异算法（diffChars / diffLines） |
| `src/modules/vendor/katex.ts` | KaTeX 适配层（katex 模块 + katex.min.css URL） |
| `src/modules/vendor/runtime.ts` | 运行时互操作辅助（`__export` / `__toESM`） |

## 功能域与模块文件

| 功能域 | 文件 | 说明 |
|---|---|---|
| entry | `modules/entry/part-1.ts` | 应用入口：动态 import、主题变量样式注入、React 根节点挂载（副作用模块） |
| auth | `modules/auth/part-1.ts`、`part-2.ts` | 登录与本地配置：登录门、飞书 / 设备码登录（relay 模式）、本地配置状态 |
| sessions | `modules/sessions/part-1.ts`、`part-2.ts` | 会话管理：侧栏会话列表、项目分组、置顶 / 搜索 / 折叠、会话头与选项、重命名 |
| transcript | `modules/transcript/part-1.ts` … `part-5.ts` | 对话渲染：气泡 / 终端双模式、结构化事件折叠、Markdown / 代码 / 公式、工具调用卡片、运行统计 |
| composer | `modules/composer/part-1.ts` … `part-7.ts` | 输入与提交：输入框、附件条、模型 / 推理强度 / 权限选择器、上下文与 Token 用量表、提交控制与中断 |
| dialogs | `modules/dialogs/part-1.ts` | 交互对话框：`tui_dialog` 的选择 / 多选 / 表单 / 提问渲染与 `dialog-respond` 响应 |
| workspace | `modules/workspace/part-1.ts`、`part-2.ts` | 工作区与文件：工作区导航、文件树、文件预览、打开方式与上传 |
| settings | `modules/settings/part-1.ts`、`part-2.ts` | 设置：主题与 UI 偏好、模型与默认 effort、Codex / 子代理模型、助手开关、重启 |
| assistant | `modules/assistant/part-1.ts` … `part-4.ts` | 智能伙伴（Standby）：代理面板、记忆、日程、审批、请求、通知、配对与桌面宠物 |
| nodes | `modules/nodes/part-1.ts`、`part-2.ts` | 跨节点访问：节点列表、节点横幅、链路状态与节点选择 |
| protocol | `modules/protocol/part-1.ts` | 协议辅助：WS 消息分发、运行投影（run projection）、错误 / 中断文案常量 |
| connection | `modules/connection/part-2.ts` | 连接层：应用外壳、工作区品牌与全局容器 |
| store | `modules/store/part-1.ts`、`part-2.ts` | 状态管理基础设施：createStore（getState / setState / subscribe + useSyncExternalStore）与会话 Map 缓存 |
| shared | `modules/shared/part-1.ts` … `part-6.ts` | 通用工具：排序 / 搜索 / 路径 / 格式化 / 剪贴板等纯函数与小组件；`part-6.ts` 收拢共用样式常量 |
| feedback | `modules/feedback/part-1.ts` | 反馈：反馈表单与提交 |
| importer | `modules/importer/part-1.ts` | 历史会话导入：扫描本机、文件导入、格式转换与恢复 |
| i18n | `modules/i18n/part-1.ts` | 标签与文案映射 |
| icons | `modules/icons/part-1.ts` … `part-3.ts` | 图标与图形：SVG 图标注册表、图标组件（Icon）与欢迎插图 |

## 懒加载模块

| 文件 | 说明 |
|---|---|
| `modules/workspace/pdf-preview.ts` | PDF 预览（pdfjs-dist + worker `?url` + cmap → `/pdfjs/cmaps/`） |
| `modules/workspace/office-content.ts` | Office 内容提取（内嵌 inflate 实现） |
| `modules/workspace/attachment-upload.ts` | 附件分片上传（被 `useUploadStore` 与入口动态 import 预热） |

## 模块约定

- **跨模块可变绑定**：顶层 `var/let` 在一个模块声明、另一个模块赋值的场景，在声明模块提供 `Set_<name>` setter（ESM 实时绑定），赋值点调用 setter。
- **循环依赖**：`modules/store/part-1.ts` 汇集了在模块顶层互相读取初始化的 store / connection / teams 逻辑，避免 ESM 循环依赖下的未初始化绑定；顶层初始化顺序由 `src/main.ts` 的导入顺序保证。
- **懒加载**：体积较大的预览 / 上传 / 终端模块通过动态 `import()` 按需加载。

## 本地模式集成

- `modules/auth/part-1.ts`：`useAuthGateStore` 包含 `auth_mode / config_ok / config_error / config_path / local_base_url / key_alias / models_count`；本地模式配置无效时 `state = "local-config"`；头像菜单在本地模式默认打开「本地配置」页签；应用本地配置成功后刷新门状态。
- `modules/entry/part-1.ts`：根组件在 `state === "local-config"` 时渲染 `LocalConfigGate`，并在侧栏页脚渲染 `LocalConfigFooterButton`（`features/auth/LocalConfigLauncher.tsx`）；页脚同一行还挂载 `TeamLauncher`（`features/teams/TeamLauncher.tsx`，由 `modules/sessions/part-1.ts` 的 `command_utils` 行渲染）。
- `modules/protocol/part-1.ts`：WS 分发处理 `local-config-changed`（派发 window 事件并刷新门状态与模型列表）。
- `modules/sessions/part-1.ts`：会话费用展示采用自适应精度（`0 < cost < 0.001` 时显示 6 位小数）。
