// sessionDae/client/src/modules/vendor/katex.ts
//
// 公式渲染（KaTeX）适配层：按需加载 KaTeX 本体与样式。
//   - `katex`：katex 模块本体，由主包在首次需要时动态 import
//   - `katexCssUrl`：katex.min.css 的 URL，用于首次插入 <link>
//
// 通过 `import("../vendor/katex.ts")` 按需加载本模块；CSS 由 Vite 作为资源发出。

import katex from "katex";
import cssUrl from "katex/dist/katex.min.css?url";

export { katex };
export const katexCssUrl: string = cssUrl;
export default katex;
