// sessionDae/client/src/__tests__/scroll-follow.test.ts
// 会话自动跟随（Helper_883_lj）语义测试：流式输出时用户上滑后不得再被自动拉回底部。

import { describe, expect, it } from "vitest";
import { Helper_883_lj } from "../modules/shared/scroll-follow.ts";

const M = (scrollTop: number, scrollHeight = 1200, viewportHeight = 600) => ({
  scrollTop,
  scrollHeight,
  viewportHeight,
});
// scrollHeight 1200 / viewport 600：底部 scrollTop = 600；distance = 600 - scrollTop

describe("Helper_883_lj 自动跟随控制器", () => {
  it("初始/底部时跟随，内容更新要求滚到底部", () => {
    const c = Helper_883_lj();
    expect(c.IsFollowing()).toBe(true);
    expect(c.ShowJumpToLatest()).toBe(false);
    c.OnProgrammaticScroll(M(600));
    expect(c.OnContentUpdate(M(600))).toEqual({ follow: true, scroll_to_bottom: true });
  });

  it("拖动滚动条上滑（无 wheel 事件）后暂停跟随，流式内容增长不再拉回底部", () => {
    const c = Helper_883_lj();
    c.OnProgrammaticScroll(M(600));
    // 上滑 40px：仍在旧的 80px 近底阈值内，但必须先暂停跟随
    expect(c.OnUserScroll(M(560)).follow).toBe(false);
    expect(c.IsFollowing()).toBe(false);
    expect(c.ShowJumpToLatest()).toBe(true);
    // 关键：内容更新即使 metrics 显示距底仅 40px，也不能自动拉回底部
    expect(c.OnContentUpdate(M(560))).toEqual({ follow: false, scroll_to_bottom: false });
    // 继续上滑
    expect(c.OnUserScroll(M(400)).follow).toBe(false);
    expect(c.OnContentUpdate(M(400))).toEqual({ follow: false, scroll_to_bottom: false });
    // 下滑但仍远离底部：保持暂停
    expect(c.OnUserScroll(M(580)).follow).toBe(false);
    expect(c.OnContentUpdate(M(580))).toEqual({ follow: false, scroll_to_bottom: false });
    // 用户自己滑回底部（<=4px 容差）才恢复跟随
    expect(c.OnUserScroll(M(596))).toEqual({ follow: true, scroll_to_bottom: false });
    expect(c.IsFollowing()).toBe(true);
    expect(c.ShowJumpToLatest()).toBe(false);
    expect(c.OnContentUpdate(M(596))).toEqual({ follow: true, scroll_to_bottom: true });
  });

  it("程序化滚动会更新基准位置，之后的上滑仍能被识别", () => {
    const c = Helper_883_lj();
    c.OnProgrammaticScroll(M(600));
    // 流式增长：程序化滚动到新的底部 700（scrollHeight 1300）
    c.OnProgrammaticScroll(M(700, 1300));
    // 用户从新底部上滑到 660：距底 40px
    expect(c.OnUserScroll(M(660, 1300)).follow).toBe(false);
    expect(c.IsFollowing()).toBe(false);
    expect(c.OnContentUpdate(M(660, 1300))).toEqual({ follow: false, scroll_to_bottom: false });
  });

  it("滚轮上滑立即暂停；跳到底部 / 提交消息恢复跟随", () => {
    const c = Helper_883_lj();
    c.OnProgrammaticScroll(M(600));
    c.OnUserWheelUp();
    expect(c.IsFollowing()).toBe(false);
    expect(c.OnContentUpdate(M(590))).toEqual({ follow: false, scroll_to_bottom: false });
    expect(c.JumpToLatest()).toEqual({ follow: true, scroll_to_bottom: true });
    expect(c.IsFollowing()).toBe(true);
    // 提交新消息：强制跟随并可滚到底
    expect(c.OnSubmit()).toEqual({ follow: true, scroll_to_bottom: true });
    // 用户再次上滑仍可暂停
    c.OnUserScroll(M(300));
    expect(c.IsFollowing()).toBe(false);
  });

  it("触控离开底部后保持暂停，回到最底部后恢复跟随", () => {
    const c = Helper_883_lj();
    c.OnProgrammaticScroll(M(600));
    c.OnTouchDetach();
    expect(c.IsFollowing()).toBe(false);
    expect(c.OnContentUpdate(M(598))).toEqual({ follow: false, scroll_to_bottom: false });
    expect(c.OnUserScroll(M(590)).follow).toBe(false);
    expect(c.IsFollowing()).toBe(false);
    expect(c.OnUserScroll(M(600)).follow).toBe(true);
    expect(c.IsFollowing()).toBe(true);
  });
});
