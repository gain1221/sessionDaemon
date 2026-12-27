// sessionDae/client/src/modules/shared/scroll-follow.ts
//
// 会话气泡视图的自动跟随（stick-to-bottom）状态机。独立成叶子模块，供 UI 与单测直接引用：
//   - 用户贴底时内容增长 → 持续跟随并滚到底部；
//   - 任何方式的向上滚动（滚轮、拖动滚动条、键盘、触控）都会暂停跟随，流式输出期间不会被重新拉回底部；
//   - 只有用户自己滚回底部（4px 容差）或点击跳到底部/提交新消息时才恢复跟随。
// 从 shared/part-3.ts 重新导出，保持既有调用点不变。

// ── FunctionDeclaration · Helper_883_lj
export function Helper_883_lj() {
  let e = !0,
    t = !1,
    n = !1,
    r = !1,
    i = 0,
    last_top = null, // 上一次观察到的 scrollTop（含程序化滚动），用于识别向上滚动方向
    a = () => n || r,
    o = () => {
      n = !1, r = !1, i = 0;
    },
    k = () => {
      n = !0, r = !1, i = 0;
    },
    s = e => Math.max(0, e.scrollHeight - e.scrollTop - e.viewportHeight),
    c = e => s(e) <= 80,
    // 底部容差（兼容缩放/小数 scrollTop，避免严格 === 0 永远无法恢复跟随）
    b = e => s(e) <= 4,
    l = t => ({
      follow: e,
      scroll_to_bottom: t
    });
  return {
    OnContentUpdate(n) {
      if (e || t) return l(!0);
      // 用户主动向上滚动（滚轮/拖动滚动条/键盘/触控）后进入暂停态：内容再增长也不自动拉回底部，
      // 否则流式输出期间会被一次次拉回最底部，表现为滚动位置“锚点跳变”。
      if (!a() && c(n)) {
        e = !0;
        return l(!0);
      }
      return l(!1);
    },
    OnUserScroll(n) {
      let prev = last_top;
      last_top = n.scrollTop;
      // 任何方式的向上滚动都先暂停自动跟随（不依赖具体输入设备）。
      if (prev !== null && n.scrollTop < prev - .5) {
        e = !1, t = !1, k();
        return l(!1);
      }
      let u;
      a() ? b(n) ? r ? (i += 1, u = i >= 2) : u = !0 : (i = 0, u = !1) : u = c(n),
        u ? (e = !0, t = !1, o()) : (e = !1, t = !1);
      return l(!1);
    },
    OnProgrammaticScroll(n) {
      n != null && typeof n.scrollTop == `number` && (last_top = n.scrollTop);
    },
    OnUserWheelUp() {
      return e = !1, t = !1, n = !0, l(!1);
    },
    OnTouchDetach() {
      return e = !1, t = !1, r = !0, i = 0, l(!1);
    },
    OnPrependApplied() {
      return l(!1);
    },
    OnSubmit() {
      return e = !0, t = !0, o(), l(!0);
    },
    JumpToLatest() {
      return e = !0, t = !0, o(), l(!0);
    },
    IsFollowing() {
      return e;
    },
    ShowJumpToLatest() {
      return !e;
    },
    HasPendingScrollToBottom() {
      return t;
    }
  };
}
