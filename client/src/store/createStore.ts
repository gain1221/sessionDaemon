// sessionDae/client/src/store/createStore.ts
//
// 类型化轻量 store 工厂 —— 与 modules/store/part-1.ts 中内置的
// CreateStoreHook_ / UseStoreBase_ / UseStoreSelector_ 语义一致：
//
//   const useXxxStore = CreateStore<T>((setState, getState, store) => ({ ...state, actions... }));
//   - 组件内：const models = useXxxStore(s => s.models)（useSyncExternalStore 订阅 + 选择器）
//   - 组件外：useXxxStore.getState() / useXxxStore.setState(patch) / useXxxStore.subscribe(listener)
//
// src/features/auth/* 等模块使用本文件的类型化版本；modules/store 使用其内置等价实现。

import { useCallback, useDebugValue, useSyncExternalStore } from "react";

export type StoreListener<T> = (state: T, prev: T) => void;
export type StoreUpdater<T> = Partial<T> | ((state: T) => Partial<T>);

export interface Store<T> {
  /** 当前状态快照。 */
  getState(): T;
  /** 初始状态（首次创建时的快照，供 SSR/首帧选择器使用）。 */
  getInitialState(): T;
  /** 合并式更新：浅合并（Object.is 判定无变化时不通知）。 */
  setState(partial: StoreUpdater<T>): void;
  /** 订阅变化，返回取消订阅函数。 */
  subscribe(listener: StoreListener<T>): () => void;
}

export interface StoreHook<T> extends Store<T> {
  /** 订阅整个状态（每次变化触发重渲染）。 */
  (): T;
  /** 订阅由选择器导出的切片（结果 Object.is 相等时不重渲染）。 */
  <S>(selector: (state: T) => S): S;
}

export type StoreCreator<T> = (
  setState: (partial: StoreUpdater<T>) => void,
  getState: () => T,
  store: Store<T>,
) => T;

/** 创建一个带 React Hook 的 store。 */
export function CreateStore<T extends object>(creator?: StoreCreator<T>): StoreHook<T> {
  const listeners = new Set<StoreListener<T>>();
  let state: T;

  const setState = (partial: StoreUpdater<T>): void => {
    const next = typeof partial === "function" ? (partial as (s: T) => Partial<T>)(state) : partial;
    if (Object.is(next, state)) return;
    const prev = state;
    state = (next === null || typeof next !== "object"
      ? (next as unknown as T)
      : Object.assign({}, state, next)) as T;
    for (const listener of listeners) listener(state, prev);
  };
  const getState = (): T => state;
  const store: Store<T> = {
    setState,
    getState,
    getInitialState: () => initialState,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const initialState: T = (state = creator ? creator(setState, getState, store) : ({} as T));
  return Object.assign(createHookForStore(store), store) as StoreHook<T>;
}

/** 只读订阅一个已存在的 Store（选择器默认恒等）。 */
export function UseStoreSelector_<T, S = T>(store: Store<T>, selector: (state: T) => S = (s) => s as unknown as S): S {
  const selected = useSyncExternalStore(
    store.subscribe,
    useCallback(() => selector(store.getState()), [store, selector]),
    () => selector(store.getInitialState()),
  );
  useDebugValue(selected);
  return selected;
}

/** 为 Store 生成可调用的 Hook（无选择器 = 整个状态）。 */
export function createHookForStore<T extends object>(store: Store<T>): StoreHook<T> {
  const hook = ((selector?: (state: T) => unknown) =>
    selector ? UseStoreSelector_(store, selector) : UseStoreSelector_(store)) as unknown as StoreHook<T>;
  return Object.assign(hook, store) as StoreHook<T>;
}
