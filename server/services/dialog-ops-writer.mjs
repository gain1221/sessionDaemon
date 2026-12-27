// web/server/services/dialog-ops-writer.mjs
//
// dialog 按键应答 ops 的配速写入（spec 2026-12-14 §4.3b）。
//
// 为什么必须配速（与 ws/input-handlers.mjs 的 drain_paced 同源理由）：按键
// 翻译表里有几行的语义依赖「CLI 在上一个键之后已经重渲染」—— 焦点（数字/方向
// 键）→ Tab 进输入模式 → 文本 → Enter；多选的数字切换与 down-walk；elicitation
// 的逐字段走位。一次性 burst 写进去会被 Ink 当成一个输入批次，全部派发到同一个
// stale `state.focusedValue` 闭包：焦点不落位、Tab 切错选项、文本被吞或落进
// 错误字段。间隔必须大于 CLI 的 ~16ms 渲染帧。
//
// `initial_length` 定格配速前缀：emitter 的 150ms 闭包之后追加的延迟 '\r' 不得
// 被拉进配速段（它需要与文本写入保持自己的 150ms 间隔，否则被 CLI 的 100ms
// paste 窗口吸收），由 drain followup 一次写完。
//
// ws/input-handlers.mjs 的内联实现被结构性冻结钉锁住（input-handlers-core
// .test.mjs 要求函数窗口内保留 drain_paced / drain_remaining 字面量），故本
// 模块是 dispatch 侧的第二份实现 —— 语义逐字对齐，靠行为测试防漂移（spec §7 债）。

export const DIALOG_OP_INTERVAL_MS = 40;
export const DIALOG_DRAIN_FOLLOWUP_MS = 200;

/**
 * 逐 op 配速写入 + 一次 drain followup。
 *
 * @param {(sid: string, data: string) => void} write_fn PTY 写入口
 * @param {string} sid 目标会话
 * @param {Array<{data: string, submit: boolean}>} ops 翻译表产出的写序列
 * @param {{setTimeout_?: typeof setTimeout, interval_ms?: number, drain_ms?: number}} [opts]
 */
export function WriteDialogOpsPaced_(write_fn, sid, ops, opts = {}) {
  const setTimeout_ = opts.setTimeout_ ?? setTimeout;
  const interval_ms = opts.interval_ms ?? DIALOG_OP_INTERVAL_MS;
  const drain_ms = opts.drain_ms ?? DIALOG_DRAIN_FOLLOWUP_MS;
  const initial_length = ops.length;
  if (initial_length === 0) return; // 空 ops：零写入、零计时器
  let cursor = 0;
  const write_op = () => {
    if (cursor >= ops.length) return;
    write_fn(sid, ops[cursor].data);
    cursor += 1;
  };
  const drain_remaining = () => {
    for (; cursor < ops.length; cursor += 1) write_fn(sid, ops[cursor].data);
  };
  const drain_paced = () => {
    while (cursor < initial_length) {
      write_op();
      if (cursor < initial_length) {
        setTimeout_(drain_paced, interval_ms);
        return;
      }
    }
    setTimeout_(drain_remaining, drain_ms);
  };
  drain_paced();
}
