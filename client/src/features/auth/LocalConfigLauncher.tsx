// sessionDae/client/src/features/auth/LocalConfigLauncher.tsx
//
// 侧栏底部的「本地配置」入口（本地模式、已进入应用时显示）：
//   - 以与「提交反馈」相同的 ghost 按钮样式，与「提交反馈」并排在同一行（侧栏页脚 command_utils 行，
//     由 sessions/part-1.ts 的页脚渲染，两者 flex:1 均分宽度）；按钮元素由本组件输出；
//   - 点击打开弹层展示 LocalConfigPanel。
// 样式复用设计令牌与 sessionDae-btn 类，五套主题下保持一致。

import * as React from "react";
import * as ReactDOM from "react-dom";
import { useAuthGateStore } from "../../modules/auth/part-1.ts";
import { LocalConfigPanel } from "./LocalConfigPanel.tsx";

const styles: Record<string, React.CSSProperties> = {
  // 与侧栏页脚 ghost 按钮（PurpleRgb_J.command_util_btn，flex:1 均分一行）一致的尺寸与排版；
  // 颜色由 sessionDae-btn--ghost 类提供（var(--muted)，悬停变深）。
  footerBtn: {
    flex: 1,
    minWidth: 0,
    height: 28,
    padding: "0 4px",
    borderRadius: 7,
    fontSize: 12,
    fontWeight: 550,
    gap: 5,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
    whiteSpace: "nowrap",
  },
  footerBtnMobile: {
    height: 44,
    minHeight: 44,
  },
  overlay: {
    position: "fixed",
    inset: 0,
    background: "rgba(var(--sessionDae-overlay-rgb), 0.4)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 120,
  },
  wrap: { position: "relative" },
  close: {
    position: "absolute",
    top: 10,
    right: 12,
    background: "transparent",
    border: "none",
    color: "color-mix(in srgb, var(--ink) 75%, var(--surface))",
    fontSize: 14,
    cursor: "pointer",
  },
};

/** 齿轮图标（与现有页脚按钮图标同尺寸/线宽，继承 currentColor）。 */
function GearGlyph_() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: "none", display: "block" }}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}

/** 侧栏页脚内联「本地配置」按钮 + 配置面板弹层（仅本地模式且已认证时渲染）。 */
export function LocalConfigFooterButton({ mobile = false }: { mobile?: boolean } = {}) {
  // 生成模块 useAuthGateStore 为 @ts-nocheck；这里以 any 选择器读取字段。
  const auth_mode = (useAuthGateStore as any)((s: any) => s.auth_mode);
  const state = (useAuthGateStore as any)((s: any) => s.state);
  const [open, setOpen] = React.useState(false);

  if (auth_mode !== "local" || state !== "authed") return null;

  return (
    <>
      <button
        type="button"
        className="sessionDae-btn sessionDae-btn--ghost"
        style={mobile ? { ...styles.footerBtn, ...styles.footerBtnMobile } : styles.footerBtn}
        title="本地配置（.sedae-config.yaml）"
        aria-label="local config"
        onClick={() => setOpen(true)}
      >
        <GearGlyph_ />
        本地配置
      </button>
      {open && ReactDOM.createPortal(
        <div style={styles.overlay} onClick={() => setOpen(false)}>
          <div style={styles.wrap} onClick={(e) => e.stopPropagation()}>
            <button type="button" style={styles.close} aria-label="关闭本地配置" onClick={() => setOpen(false)}>✕</button>
            <LocalConfigPanel variant="panel" on_applied={() => setOpen(false)} />
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

export default LocalConfigFooterButton;
