// sessionDae/client/src/modules/vendor/runtime.ts
//
// Rolldown/Vite 运行时互操作辅助的最小实现：
//   `__export`：把 { key: () => value } 惰性 thunk 对象包装成带 getter 的命名空间对象；
//   `__toESM`：CJS 模块 → ESM 命名空间互操作（仅用于构建产物胶水）。
//
// 调用点：顶层 `var X = __export({ Foo: () => FooImpl })`（跨模块懒加载的命名空间）。
// 函数声明在模块链接阶段提升，跨模块循环依赖中调用也安全。

/** 把 { key: () => value } 惰性 thunk 对象包装成带 getter 的命名空间对象。 */
export function __export(thunk_map: Record<string, () => any>): any {
  const target = Object.setPrototypeOf({}, null);
  for (const key in thunk_map) {
    Object.defineProperty(target, key, { get: thunk_map[key], enumerable: true });
  }
  return target;
}

/** CJS 模块对象 → ESM 命名空间形态。 */
export function __toESM(mod: any, isNodeMode?: number): any {
  if (mod && typeof mod === "object" || typeof mod === "function") {
    for (const key of Object.getOwnPropertyNames(mod)) {
      if (key !== "default") {
        Object.defineProperty(mod, key, { get: () => mod[key], enumerable: true });
      }
    }
  }
  return mod && !mod.__esModule ? Object.defineProperty(mod || {}, "default", { value: mod, enumerable: true }) : mod;
}
