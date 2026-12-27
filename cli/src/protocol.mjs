// sessionDae/cli/src/protocol.mjs
//
// 服务端 PTY 协议输出（与 server/pty-parser.mjs、structured-tap.mjs、run-registry.mjs 对齐）：
//   - OSC 9998：运行状态 / run 身份（status / bg / process_nonce / run_rev / turn /
//     submission_ids / cli_pid / semantic_submit / semantic_interrupt / atomic_submit）
//   - OSC 9999：上下文占用与 token/费用累计（limit / used / cost / cr / cc / it / ot）
//   - OSC 9997：结构化事件 base64(JSON)（user_message / assistant_message / tool_call /
//     tool_result / tui_dialog / param_change / error / system）

import { randomBytes } from "node:crypto";

const BEL = "\x07";

export function Osc_(code, payload) {
  return `\x1b]${code};${payload}${BEL}`;
}

export function B64Json_(value) {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64");
}

/**
 * @param {{ write: (s: string) => void, pid?: number, nonce?: string }} opts
 */
export function CreateProtocol_({ write, pid = process.pid, nonce = randomBytes(8).toString("hex") } = {}) {
  let runRev = 0;
  let turnSeq = 0;
  let msgSeq = 0;
  let eventSeq = 0;
  let toolUseSeq = 0;
  let currentTurn = "";
  let running = false;

  const NextEventId_ = () => `sd-${nonce.slice(0, 4)}-${++eventSeq}`;
  const NextMsgId_ = () => `msg-${nonce.slice(0, 6)}-${++msgSeq}`;
  const NextToolUseId_ = () => `toolu_${nonce.slice(0, 6)}_${++toolUseSeq}`;

  function EmitEvent_(event) {
    const payload = { id: NextEventId_(), time: Date.now(), metadata: {}, ...event };
    write(Osc_("9997", B64Json_(payload)));
    return payload;
  }

  function EmitStatus_(status, extra = {}) {
    const fields = {
      status,
      bg: 0,
      agents: 0,
      process_nonce: nonce,
      run_rev: runRev,
      turn: currentTurn,
      submission_ids: B64Json_([]),
      cli_pid: pid,
      semantic_submit: 0,
      semantic_interrupt: 0,
      atomic_submit: 0,
      ...extra,
    };
    write(Osc_("9998", Object.entries(fields).map(([k, v]) => `${k}=${v}`).join(";")));
  }

  function EmitContext_(usage = {}) {
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    const limit = num(usage.limit) || 200_000;
    const used = Math.max(0, Math.min(limit, Math.round(num(usage.used))));
    const cost = Number(num(usage.cost).toFixed(8));
    const payload = `limit=${limit};used=${used};cost=${cost};cr=${num(usage.cr)};cc=${num(usage.cc)};it=${num(usage.it)};ot=${num(usage.ot)}`;
    write(Osc_("9999", payload));
  }

  function BeginTurn_() {
    turnSeq += 1;
    runRev += 1;
    currentTurn = `turn-${turnSeq}`;
    running = true;
    return currentTurn;
  }

  function EndTurn_(status = "idle") {
    running = false;
    runRev += 1;
    EmitStatus_(status);
  }

  function EmitParamChange_(params) {
    if (!params || typeof params !== "object") return;
    EmitEvent_({ type: "param_change", content: { params } });
  }

  return {
    Nonce: () => nonce,
    Pid: () => pid,
    NextEventId_,
    NextMsgId_,
    NextToolUseId_,
    EmitEvent_,
    EmitStatus_,
    EmitContext_,
    BeginTurn_,
    EndTurn_,
    EmitParamChange_,
    CurrentTurn: () => currentTurn,
    IsRunning: () => running,
    RunRev: () => runRev,
  };
}

// 供交互 UI / 测试复用
export const ProtocolConstants_ = { BEL };
