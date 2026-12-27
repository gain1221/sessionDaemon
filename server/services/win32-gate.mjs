// web/server/services/win32-gate.mjs
// Windows ConPTY 输入向 OSC 丢弃的门禁单源 (spec 2026-10-16 §3.0)。
// 运行时求值 (不在模块顶层缓存 process.platform —— 若缓存, 测试进程启动时
// 固化的值会让 SetWin32OverrideForTests_ 注入对实际门禁读取无效); 测试通过
// SetWin32OverrideForTests_ 注入 override_。六处门禁 (submit / interrupt /
// dialog semantic-respond / shell-kill kill_task / esc 映射 / 注释) 共用本单源,
// 集中错误映射 + 测试注入, 见 spec §3.0。
let override_ = null;
export function SetWin32OverrideForTests_(v) { override_ = v; }
export function IsWin32_() { return override_ ?? (process.platform === "win32"); }
