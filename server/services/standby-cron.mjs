// web/server/services/standby-cron.mjs — the owner's scheduled tasks' time rules (personal-assistant M6 design §2).
//
// Standard 5-field cron (minute hour day-of-month month day-of-week; *, lists, ranges, steps), evaluated in an
// IANA time zone through Intl (no dependency). Day-of-month and day-of-week follow cron's classic rule: when both
// are restricted, a day matches if EITHER does. Everything here is pure: the sweep asks for the latest slot due, the
// page for the next one, the config validation for the gaps.

const FIELDS = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "dom", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "dow", min: 0, max: 7 }, // 0 and 7 are both Sunday
];

export class CronError extends Error {}

function ParseField_(text, { name, min, max }) {
  const out = new Set();
  for (const part of text.split(",")) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (m == null) throw new CronError(`${name}: "${part}" is not a cron term`);
    const step = m[2] != null ? Number(m[2]) : 1;
    if (!(step >= 1)) throw new CronError(`${name}: step must be at least 1`);
    let lo = min;
    let hi = max;
    if (m[1] !== "*") {
      const [a, b] = m[1].split("-").map(Number);
      lo = a;
      hi = b ?? (m[2] != null ? max : a);
    }
    if (lo < min || hi > max || lo > hi) throw new CronError(`${name}: ${part} is outside ${min}-${max}`);
    for (let v = lo; v <= hi; v += step) out.add(name === "dow" && v === 7 ? 0 : v);
  }
  return out;
}

/** → {minute, hour, dom, month, dow: Set<number>, dom_star, dow_star}. Throws CronError. */
export function ParseCron(expr) {
  const parts = String(expr ?? "").trim().split(/\s+/);
  if (parts.length !== 5) throw new CronError("a cron rule has 5 fields: minute hour day-of-month month day-of-week");
  const out = {};
  FIELDS.forEach((f, i) => { out[f.name] = ParseField_(parts[i], f); });
  // Vixie cron: a day field that STARTS with "*" (also "*/2") is "starred" — then the two day fields AND; when
  // neither is starred they OR (review fix: only a bare "*" counted, so "*/2" ORed with day-of-week).
  out.dom_star = parts[2].startsWith("*");
  out.dow_star = parts[4].startsWith("*");
  return out;
}

const FMT = new Map();
function Fmt_(tz) {
  let f = FMT.get(tz);
  if (f == null) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", weekday: "short" });
    FMT.set(tz, f);
  }
  return f;
}
const DOW = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** The wall-clock fields of an instant in `tz`. Throws RangeError on an unknown zone. */
export function LocalFields(ms, tz) {
  const o = {};
  for (const p of Fmt_(tz).formatToParts(new Date(ms))) o[p.type] = p.value;
  return { year: Number(o.year), minute: Number(o.minute), hour: Number(o.hour) % 24, dom: Number(o.day), month: Number(o.month), dow: DOW[o.weekday] };
}

/** The local calendar day of an instant in `tz`, "YYYY-MM-DD" — the daily caps' day (review fix: not the UTC day). */
export function LocalDay(ms, tz) {
  const f = LocalFields(ms, tz);
  return `${f.year}-${String(f.month).padStart(2, "0")}-${String(f.dom).padStart(2, "0")}`;
}

/** The local wall-clock minute of an instant, "YYYY-MM-DD HH:mm" — two instants with the same one are a DST repeat. */
export function LocalWall(ms, tz) {
  const f = LocalFields(ms, tz);
  return `${LocalDay(ms, tz)} ${String(f.hour).padStart(2, "0")}:${String(f.minute).padStart(2, "0")}`;
}

export function ValidTimeZone(tz) {
  try {
    Fmt_(tz);
    return true;
  } catch {
    return false;
  }
}

// The days a month can have (February 29 counts: it fires in leap years).
const MONTH_DAYS = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * Properties of the RULE alone — never of today's date (review fix: a check that scanned "the next 8 days" accepted a
 * rule today and refused the same stored config at a later boot, faulting the agent).
 *   AtMostHourly: with one minute value, consecutive fires are whole hours apart (adjacent hours, midnight, a DST
 *     repeat — all ≥ 60 min); with two or more, two fire inside one hour.
 *   EverFires: some (month, day) the rule allows exists — or day-of-week is restricted (some weekday always comes).
 */
export function AtMostHourly(c) {
  return c.minute.size === 1;
}
export function EverFires(c) {
  if (c.hour.size === 0 || c.minute.size === 0 || c.month.size === 0 || c.dow.size === 0) return false;
  let some_day = false;
  for (const m of c.month) for (const d of c.dom) if (d <= MONTH_DAYS[m]) some_day = true;
  // OR (neither day field starred): any weekday the rule names comes every week. AND: a valid date is needed, and
  // every valid date falls on every weekday over the calendar's cycle.
  return c.dom_star || c.dow_star ? some_day : some_day || c.dow.size > 0;
}

function DayMatches_(c, f) {
  const dom = c.dom.has(f.dom);
  const dow = c.dow.has(f.dow);
  return c.dom_star || c.dow_star ? dom && dow : dom || dow;
}

export function Matches(c, ms, tz) {
  const f = LocalFields(ms, tz);
  return c.minute.has(f.minute) && c.hour.has(f.hour) && c.month.has(f.month) && DayMatches_(c, f);
}

const MIN = 60_000;
const floorMin = (ms) => Math.floor(ms / MIN) * MIN;

const SameDay_ = (a, b) => a.year === b.year && a.month === b.month && a.dom === b.dom;

// The skip over a day that cannot match (review fix: hour steps alone cost ~53 ms per yearly rule per tick): to
// the next day's FIRST minute (forward) or the previous day's LAST minute (backward), as instants. "The rest of
// today" in wall minutes is only an estimate — under summer time a day is 23, 24 or 25 hours long (review 810 #38:
// from 01:30 on a 23-hour day the estimate landed at 01:00 the next day, and a rule at hour 0 never fired that
// day). So the landing is checked against the wall clock and walked to the day's edge, a minute at a time (at most
// the hour the estimate can be off by; the day's first minute is not 00:00 where the day began at 01:00, and its
// last is not 23:59 where the day ended early — the edge is wherever the neighbouring minute is another day).
function DaySkip_(f, t, tz, dir) {
  const into = f.hour * 60 + f.minute; // minutes since local midnight
  let next = dir > 0 ? t + (24 * 60 - into) * MIN : t - (into + 1) * MIN;
  // Still on the day that cannot match: the day ran longer than the estimate assumed.
  while (SameDay_(LocalFields(next, tz), f)) next += dir * MIN;
  // Forward: the minute before the landing must be another day. Backward: the minute after it must be.
  const g = () => LocalFields(next, tz);
  while (dir > 0 ? SameDay_(LocalFields(next - MIN, tz), g()) : SameDay_(g(), LocalFields(next + MIN, tz))) next -= dir * MIN;
  return next - t;
}

// One step of a scan: the instant matches → 0; its hour cannot match (wrong month, day or hour) → jump to the next
// (or previous) whole local hour; else one minute. Hour-level skipping keeps a yearly rule at ~10k looks, not 500k.
function Step_(c, t, tz, dir) {
  const f = LocalFields(t, tz);
  // A day that cannot match is skipped whole.
  if (!(c.month.has(f.month) && DayMatches_(c, f))) return DaySkip_(f, t, tz, dir);
  const hour_ok = c.hour.has(f.hour);
  if (hour_ok && c.minute.has(f.minute)) return 0;
  if (!hour_ok) {
    if (dir > 0) return (60 - f.minute) * MIN; // the next real minute of the next wall hour, whatever the clock did
    // Backward: the last minute before THIS wall hour. The wall estimate can land too early where summer time
    // moved the clock inside that hour (a 30-minute shift: 02:30 back to 01:29 skipped 01:30–01:59), so the
    // landing walks forward to the minute whose successor is in this wall hour.
    const in_hour = (x) => x.hour === f.hour && (f.hour !== 0 || SameDay_(x, f));
    let next = t - (f.minute + 1) * MIN;
    while (!in_hour(LocalFields(next + MIN, tz))) next += MIN;
    return next - t;
  }
  return dir * MIN;
}

/** The latest slot (a whole minute) at or before `now_ms` and strictly after `after_ms`; null if none within 400 days. */
export function LatestSlot(c, tz, now_ms, after_ms) {
  const stop = Math.max(after_ms, now_ms - 400 * 86_400_000);
  for (let t = floorMin(now_ms); t > stop;) {
    const d = Step_(c, t, tz, -1);
    if (d === 0) return t;
    t += d;
  }
  return null;
}

/** The next slot strictly after `from_ms`, within `horizon_ms` (default 400 days); null if none. */
export function NextSlot(c, tz, from_ms, horizon_ms = 400 * 86_400_000) {
  const end = from_ms + horizon_ms;
  for (let t = floorMin(from_ms) + MIN; t <= end;) {
    const d = Step_(c, t, tz, 1);
    if (d === 0) return t;
    t += d;
  }
  return null;
}

/** The smallest gap between consecutive slots in [from, from + window]; Infinity with fewer than two. */
export function MinGapMs(c, tz, from_ms, window_ms = 8 * 86_400_000) {
  let prev = null;
  let gap = Infinity;
  const end = from_ms + window_ms;
  for (let t = floorMin(from_ms); t <= end;) {
    const d = Step_(c, t, tz, 1);
    if (d === 0) {
      if (prev != null) gap = Math.min(gap, t - prev);
      prev = t;
      t += MIN;
    } else {
      t += d;
    }
  }
  return gap;
}
