// sessionDae/client/src/main.ts
//
// 前端入口（index.html 的 <script type="module" src="/src/main.ts"> 加载）：
//   1. 引入全局样式（四套主题令牌 + 基础样式 + 各功能域样式 + 响应式/动画）；
//   2. 引入应用入口模块（副作用模块）：注入主题变量 <style id="sessionDae-theme-vars">、
//      预加载附件上传模块、调用 ReactDOM.createRoot(document.getElementById("root")).render(<App/>)。
//
// 应用代码位于 src/modules/** 与本目录下的协议类型（src/protocol）、
// 连接与状态基础设施（src/store）、本地配置面板（src/features/auth）等模块。

import "./styles/index.css";
import "./modules/entry/part-1.ts";
