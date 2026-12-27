// sessionDae/client/src/features/auth/LocalConfigGate.tsx
//
// 本地模式的全屏「配置缺失/无效」登录门：
// 当 /api/auth/status 报告 auth_mode === "local" 且 config_ok === false 时，由根组件渲染本视图
// （替代 relay 模式的飞书/设备码登录页），展示三种配置方式（读取 Claude 配置 / 读取 Codex 配置 /
// 手动填写 URL 与 API Key）。配置成功后刷新页面重新进入应用。

import * as React from "react";
import { LocalConfigPanel } from "./LocalConfigPanel.tsx";

const styles: Record<string, React.CSSProperties> = {
  page: {
    height: "100%",
    minHeight: "100vh",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    background: "var(--bg)",
    color: "var(--ink)",
    padding: 24,
  },
};

export function LocalConfigGate() {
  return (
    <div style={styles.page} data-testid="local-config-gate">
      <LocalConfigPanel variant="gate" on_applied={() => window.location.reload()} />
    </div>
  );
}

export default LocalConfigGate;
