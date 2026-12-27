// web/server/services/gen0-raw-strays.mjs
//
// Pure helpers for the gen-0 lazy first-open migration (spec
// docs/superpowers/specs/2026-09-18-gen0-auto-migration.md §5.5, 裁决③/H5):
// raw-tail strays extraction, burst cross-check (observation-only), and the
// strays-into-synthesis merge with (time, order) stable sort. Ported from the
// two-session live-validated experiment /root/rawlog-seed-exp/synthesize.py
// (pass3 + V4). No ctx, no fs — gen0-migration.mjs orchestrates those.
//
// Plan: docs/superpowers/plans/2026-09-18-gen0-auto-migration-plan.md (t-3)

import { ParseRawTailStructured_ } from "./structured-tap.mjs";

// 裁决③:仅这三个 raw 侧类型 verbatim 并入;其余(burst 的 assistant/
// tool_call/tool_result/user)不并入 —— journal 是会话内容唯一真相源。
export const STRAY_TYPES = new Set(["task_started", "status_change", "param_change"]);

/** 一次性 raw tail 解析(strays + burst 交叉核对输入)。永不抛。 */
export function ParseRawTailForMigration_(raw_tail) {
  const events = ParseRawTailStructured_(raw_tail);
  const strays = events.filter((e) => STRAY_TYPES.has(e?.type));
  const burst_assistant = events.filter((e) => e?.type === "assistant_message");
  return { strays, burst_assistant };
}

/**
 * H5 burst 交叉核对(synthesize.py V4 逐档移植)。观测不阻断:nomatch 合法
 * 存在(kill -9 半截消息不在 journal,§7-3)。total = burst mid 总数(含空);
 * exact/partial/nomatch 只对非空 mid 计。text/thinking 双序比较。
 * 档位优先级 exact > substring(burst ⊂ synth)> prefix-of-burst(synth ⊂ burst),
 * len(burst) > 20 才可非 exact 匹配。
 */
export function BurstCrossCheck_(synth_events, burst_assistant) {
  const burst_by_mid = new Map();      // mid -> 累积 text+thinking(raw 侧多 fragment 拼接)
  for (const e of burst_assistant) {
    const mid = e?.message_id;
    if (!mid) continue;
    const prev = burst_by_mid.get(mid) || "";
    burst_by_mid.set(mid, prev + ((e.content?.text) || "") + ((e.content?.thinking) || ""));
  }
  const synth_msgs = synth_events.filter((e) => e?.type === "assistant_message");
  let exact = 0, partial = 0, nomatch = 0;
  for (const [, btxt] of burst_by_mid) {
    if (!btxt.trim()) continue;        // 空 burst 不评估(Python :235 同)
    let rank = 0;                      // 0 none / 1 prefix / 2 substring / 3 exact
    for (const se of synth_msgs) {
      const text = se.content?.text || "";
      const thinking = se.content?.thinking || "";
      if (!text && !thinking) continue;
      for (const cand of [text + thinking, thinking + text]) {
        if (btxt === cand) { rank = 3; break; }
        if (btxt.length > 20 && cand.includes(btxt)) rank = Math.max(rank, 2);
        else if (btxt.length > 20 && btxt.includes(cand)) rank = Math.max(rank, 1);
      }
      if (rank === 3) break;
    }
    if (rank === 3) exact += 1;
    else if (rank >= 1) partial += 1;
    else nomatch += 1;
  }
  return { exact, partial, nomatch, total: burst_by_mid.size };
}

/**
 * strays 并入合成流(synthesize.py pass3 + 终排序)。synth 事件 order key
 * 0..M-1(其既有文件序),strays 接续 M..M+N-1(raw 解析文件序);
 * (time, order) 稳定排序。strays VERBATIM(CLI 原生 id/字段,不重戳)。
 * stray 缺 time 时按 0 参与排序(实践中 CLI 恒带 time,纯防御)。
 */
export function MergeStraysIntoSynth_(synth_events, strays) {
  const norm = (t) => (typeof t === "number" && Number.isFinite(t) ? t : 0);
  const items = synth_events.map((event, order) => ({ time: norm(event.time), order, event }));
  const base = synth_events.length;
  strays.forEach((event, i) => items.push({ time: norm(event.time), order: base + i, event }));
  items.sort((a, b) => a.time - b.time || a.order - b.order);
  return items.map((x) => x.event);
}
