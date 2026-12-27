// web/server/services/standby-schedules.mjs — the owner's scheduled tasks firing (personal-assistant M6 design §2).
//
// Every tick: each schedule in the LIVE config is compared with its folded state (armed at / paused / last slot).
// A schedule seen for the first time, or resumed, is ARMED at the current minute — nothing before it is ever
// caught up. Due = the latest slot of its cron rule at or before now, after both its arm time and its last slot:
// only that one fires (decision 2: a service that was down catches up the most recent miss, marked late; older
// misses are skipped). Firing opens an ordinary request (the owner's, source "schedule") with its request_new
// trigger, in ONE batch keyed by schedule and slot — a replay never fires twice. A daily cap across all schedules
// holds the rest (schedule_skipped, once per slot). Pure decision (DueScheduleSlot) + a small commit loop.

import { WriteBlob } from "./standby-blobs.mjs";
import { LatestSlot, LocalDay, LocalWall, ParseCron } from "./standby-cron.mjs";
import { DEFAULT_SCHEDULE_MAX_PER_DAY, DEFAULT_SCHEDULE_TIMEZONE, NewRequestId, LiveAgentConfig } from "./standby-paths.mjs";
import { CommitBatch } from "./standby-commit-batch.mjs";

// A slot this much older than now is a catch-up (the service was not running at its time).
export const LATE_AFTER_MS = 2 * 60 * 1000;
const MIN = 60_000;

/**
 * What one schedule should do now (pure): {act: "arm"} | {act: "pause"} | {act: "fire", slot_ms, late} | null.
 * `state` = the folded {armed_at, paused, last_slot} (undefined = never seen).
 */
/** The rule a schedule is armed for: its cron and the time zone it reads in. */
export const ScheduleFingerprint = (sched, tz) => `${sched.cron}|${tz}`;

export function DueScheduleSlot(sched, state, now_ms, tz, { boot_ms = -Infinity } = {}) {
  if (sched.paused === true) return state != null && state.paused !== true ? { act: "pause" } : null;
  if (state == null || state.paused === true || state.armed_at == null) return { act: "arm" };
  // An edited rule (or time zone) re-arms (review fix): no slot of the old rule's past is ever "caught up".
  if (state.fingerprint != null && state.fingerprint !== ScheduleFingerprint(sched, tz)) return { act: "arm" };
  const armed_ms = Date.parse(state.armed_at);
  const last_ms = state.last_slot != null ? Date.parse(state.last_slot) : -Infinity;
  const after = Math.max(armed_ms, last_ms);
  let cron;
  try {
    cron = ParseCron(sched.cron);
  } catch {
    return null; // the config validation refuses a bad rule; a stale one here simply never fires
  }
  const slot = LatestSlot(cron, tz, now_ms, after);
  if (slot == null) return null;
  // A DST fall-back repeats a wall-clock minute (review fix): the second instance of the same local time is not a
  // second slot.
  if (Number.isFinite(last_ms) && LocalWall(slot, tz) === LocalWall(last_ms, tz)) return null;
  // Late = the slot passed while this process was not running (review fix: a tick that came late because the sweep
  // was busy is on time — "补跑" claims the service was down).
  return { act: "fire", slot_ms: slot, late: slot < boot_ms - LATE_AFTER_MS };
}

const UtcDay_ = (ms) => new Date(ms).toISOString().slice(0, 10);

export function CreateScheduler({ agent_config, paths, log, projection, now: now_in = () => new Date().toISOString(), boot_ms = null, on_error = null }) {
  // The clock may answer a Date or an ISO string: always an ISO string here.
  const now = () => { const v = now_in(); return v instanceof Date ? v.toISOString() : String(v); };
  const Cfg_ = () => LiveAgentConfig(agent_config);
  // When this process started reading schedules: a slot before it passed while the service was down.
  const started_ms = boot_ms ?? Date.parse(now());

  // The one append-then-apply bridge, shared with every standby writer (review 810 #42 — the identical local
  // copy this file used to carry is the drift the batch module exists to end).
  const Commit_ = (batch, events) => CommitBatch(log, projection, batch, events);

  // A schedule's fault is reported here — {schedule_id, error} — and never throws on: the pass goes on either way.
  function Report_(sched, e) {
    if (typeof on_error !== "function") return;
    try {
      on_error({ schedule_id: sched?.id ?? null, error: e });
    } catch { /* a diagnostic that fails never stops the pass */ }
  }

  /** One pass. Never throws for one schedule. → {fired, skipped, armed} */
  function RunOnce() {
    const cfg = Cfg_();
    const out = { fired: 0, skipped: 0, armed: 0 };
    const list = Array.isArray(cfg?.schedules) ? cfg.schedules : [];
    if (list.length === 0) return out;
    const tz = cfg.schedule_timezone ?? DEFAULT_SCHEDULE_TIMEZONE;
    const cap = cfg.schedule_max_per_day ?? DEFAULT_SCHEDULE_MAX_PER_DAY;
    const now_iso = now();
    const now_ms = Date.parse(now_iso);
    const at_min = new Date(Math.floor(now_ms / MIN) * MIN).toISOString();
    for (const sched of list) {
      try {
        const p = projection.Get();
        const d = DueScheduleSlot(sched, p.schedules?.[sched.id], now_ms, tz, { boot_ms: started_ms });
        if (d == null) continue;
        if (d.act === "arm") {
          Commit_(`schedule:${sched.id}:arm:${at_min}:${ScheduleFingerprint(sched, tz)}`, [{ type: "schedule_armed", schedule_id: sched.id, at: at_min, fingerprint: ScheduleFingerprint(sched, tz) }]);
          out.armed += 1;
          continue;
        }
        if (d.act === "pause") {
          Commit_(`schedule:${sched.id}:pause:${at_min}`, [{ type: "schedule_paused", schedule_id: sched.id, at: at_min }]);
          continue;
        }
        const slot = new Date(d.slot_ms).toISOString();
        const day = LocalDay(now_ms, tz);
        const today = p.schedule_day?.day === day ? p.schedule_day.count : 0;
        if (today >= cap) {
          Commit_(`schedule:${sched.id}:skip:${slot}`, [{ type: "schedule_skipped", schedule_id: sched.id, slot, reason: "daily_cap", at: now_iso }]);
          out.skipped += 1;
          continue;
        }
        const request_id = NewRequestId(new Date(now_ms));
        const title = sched.text.split("\n")[0].slice(0, 120);
        const lines = [
          sched.text,
          "",
          `（来自定时任务 ${sched.id}，规则 \`${sched.cron}\`（${tz}）${d.late ? `；这是补跑：原定 ${slot} 时服务没有运行` : ""}${sched.repo ? `；仓库 ${sched.repo}` : ""}）`,
        ];
        Commit_(`schedule:${sched.id}:fire:${slot}`, [
          { type: "schedule_fired", schedule_id: sched.id, slot, late: d.late, request_id, at: now_iso, day },
          {
            type: "request_opened", request_id, title, author: cfg.owner.email, source: "schedule",
            origin: { channel: "schedule", schedule_id: sched.id, slot, ...(d.late ? { late: true } : {}) },
            requirement: WriteBlob(paths, lines.join("\n")),
          },
          { type: "trigger_fired", trigger_id: `schedule:${sched.id}:${slot}`, request_id, kind: "request_new", note: `scheduled task ${sched.id}${d.late ? " (a late catch-up)" : ""}`, at: now_iso },
        ]);
        out.fired += 1;
      } catch (e) {
        // One schedule's fault never stops the others; the next tick retries it.
        Report_(sched, e);
      }
    }
    return out;
  }

  return { RunOnce };
}
