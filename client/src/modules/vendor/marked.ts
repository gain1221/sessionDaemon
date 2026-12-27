// sessionDae/client/src/modules/vendor/marked.ts
//
// Markdown 渲染依赖适配层：统一导出 `marked` 包的 Marked / Lexer 类，
// 并补上 marked 18.x 不再导出的字符/行级 diff 工具（见 ./marked-diff.ts）。

export { Marked as MarkedClass, Tokenizer as MarkedLexer } from "marked";
export { diffChars as markedDiffChars, diffLines as markedDiffLines } from "./marked-diff.ts";
