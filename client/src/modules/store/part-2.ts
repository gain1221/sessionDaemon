// sessionDae/client/src/modules/store/part-2.ts
// @ts-nocheck —— 模块内部使用宽松类型；对外类型由 src/protocol/* 与 src/store/* 的类型声明提供。
//
// 功能域：store — 状态管理基础设施：createStore（getState/setState/subscribe + useSyncExternalStore）与会话 Map 缓存。
// 说明：模块内部的部分局部变量使用简短命名（作用域局部，不影响对外 API）。

import { Helper_1360_T } from "../connection/part-2.ts";
import { Helper_1358_C, useDialogStore } from "../dialogs/part-1.ts";
import { Helper_1356_b, Set_Util_1357_x } from "../shared/part-5.ts";
import { useConnectionStore } from "./part-1.ts";

// ── FunctionDeclaration · DialogRespond_
function DialogRespond_() {
  if (useConnectionStore.getState().status !== `connected`) return;
  let e = Date.now(),
    t = useDialogStore.getState().dialogs_,
    n = [];
  for (let [r, i] of t) {
    let t = i.pending_request;
    t !== void 0 && i.pending_since !== void 0 && (e - i.pending_since < Helper_1356_b(i.pending_attempt ?? 0) || (useConnectionStore.getState().Send({
      type: `dialog-respond`,
      session_id: r,
      request_id: t.rid,
      response: Helper_1358_C(i, t)
    }), n.push(r)));
  }
  n.length !== 0 && useDialogStore.setState(e => {
    let t = new Map(e.dialogs_);
    for (let e of n) {
      let n = t.get(e);
      n?.pending_request !== void 0 && n.pending_since !== void 0 && t.set(e, {
        ...n,
        pending_attempt: (n.pending_attempt ?? 0) + 1
      });
    }
    return {
      dialogs_: t
    };
  });
}

// ── FunctionDeclaration · Helper_1361_E
export function Helper_1361_E() {
  Set_Util_1357_x(null), DialogRespond_(), Helper_1360_T();
}
