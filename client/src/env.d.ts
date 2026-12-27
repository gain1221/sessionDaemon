// sessionDae/client/src/env.d.ts
// Vite 客户端类型声明补充：`?url` 资源导入返回字符串 URL；CSS 导入由 vite/client 提供类型。

declare module "*?url" {
  const url: string;
  export default url;
}
