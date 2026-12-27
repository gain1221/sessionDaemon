// sessionDae/client/src/modules/i18n/part-1.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：i18n — 标签与文案映射。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import { Set_Util_1017_aR, Set_Util_1017_iR, Util_1017_aR, Util_1017_iR } from "../shared/part-4.ts";

// ── FunctionDeclaration · Helper_235_nl
export function Helper_235_nl(e) {
  return [...e].sort((e, t) => e.id.localeCompare(t.id));
}

// ── FunctionDeclaration · Helper_1018_oR
export function Helper_1018_oR(e) {
  return e >= 1e3 ? (Util_1017_iR === null && Set_Util_1017_iR(new Intl.NumberFormat(`en-US`, {
    notation: `compact`,
    maximumFractionDigits: 1,
    minimumFractionDigits: 1
  })), Util_1017_iR.format(e).toLowerCase()) : (Util_1017_aR === null && Set_Util_1017_aR(new Intl.NumberFormat(`en-US`, {
    notation: `compact`,
    maximumFractionDigits: 1,
    minimumFractionDigits: 0
  })), Util_1017_aR.format(e).toLowerCase());
}

// ── FunctionDeclaration · Helper_1019_sR
export function Helper_1019_sR(e) {
  return e >= 999500 ? `${(e / 1e6).toFixed(3)}m` : Helper_1018_oR(e);
}

// ── FunctionDeclaration · Helper_1198_TK
export function Helper_1198_TK(e, t) {
  return [...(t ? e : e.filter(e => e.state === `active` || e.state === `unconfirmed`))].sort((e, t) => String(t.added_at ?? ``).localeCompare(String(e.added_at ?? ``)));
}
