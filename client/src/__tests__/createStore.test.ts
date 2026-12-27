// sessionDae/client/src/__tests__/createStore.test.ts
// 手写 store 工厂（src/store/createStore.ts）的语义测试。

import { describe, expect, it, vi } from "vitest";
import { CreateStore } from "../store/createStore.ts";

describe("CreateStore", () => {
  type State = { count: number; label: string; inc: () => void; setLabel: (v: string) => void };

  function MakeCounter_() {
    return CreateStore<State>((setState, getState) => ({
      count: 0,
      label: "init",
      inc: () => setState({ count: getState().count + 1 }),
      setLabel: (v: string) => setState({ label: v }),
    }));
  }

  it("getState / setState 合并更新并保持函数引用", () => {
    const store = MakeCounter_();
    expect(store.getState().count).toBe(0);
    store.getState().inc();
    store.getState().inc();
    expect(store.getState().count).toBe(2);
    store.getState().setLabel("x");
    expect(store.getState().label).toBe("x");
    expect(store.getState().count).toBe(2);
  });

  it("订阅收到 (state, prev)，Object.is 相等不通知，可取消订阅", () => {
    const store = MakeCounter_();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    store.getState().inc();
    expect(listener).toHaveBeenCalledTimes(1);
    const [next, prev] = listener.mock.calls[0];
    expect(next.count).toBe(1);
    expect(prev.count).toBe(0);
    // 更新器返回同一状态引用（Object.is 相等）时不通知
    store.setState((s) => s);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    store.getState().inc();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("getInitialState 返回首次创建时的快照", () => {
    const store = MakeCounter_();
    expect(store.getInitialState().count).toBe(0);
    store.getState().inc();
    expect(store.getInitialState().count).toBe(0);
    expect(store.getState().count).toBe(1);
  });

  it("函数式更新接收当前状态", () => {
    const store = MakeCounter_();
    store.setState((s) => ({ count: s.count + 10 }));
    expect(store.getState().count).toBe(10);
  });
});
