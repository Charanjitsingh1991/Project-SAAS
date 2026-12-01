/** Pure scheduling helpers for emailed KPI digests (no I/O). */
import { ALL_MODULES } from "./plans";
import type { ModuleKey } from "./roles";

export type ReportFrequency = "daily" | "weekly" | "monthly";

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

export type Schedule = { frequency: ReportFrequency; weekday: number; dayOfMonth: number };

/** Calendar date (YYYY-MM-DD) of an instant in a timezone. */
export function localYmd(d: Date, tz: string) {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

const parts = (ymd: string) => ymd.split("-").map(Number) as [number, number, number];
const ymdOf = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

export function weekdayOf(ymd: string) {
  const [y, m, d] = parts(ymd);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function addDays(ymd: string, n: number) {
  const [y, m, d] = parts(ymd);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** The most recent scheduled send date on or before `today`. */
export function lastScheduledYmd(s: Schedule, today: string) {
  if (s.frequency === "daily") return today;
  if (s.frequency === "weekly") return addDays(today, -((weekdayOf(today) - s.weekday + 7) % 7));
  const [y, m, d] = parts(today);
  const thisMonth = Math.min(s.dayOfMonth, daysInMonth(y, m));
  if (d >= thisMonth) return ymdOf(y, m, thisMonth);
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  return ymdOf(py, pm, Math.min(s.dayOfMonth, daysInMonth(py, pm)));
}

/**
 * Whether a digest should go out now. A slot is due once its date has arrived and nothing was sent
 * (or the subscription created) on or after it, so a missed cron run is caught up the next day
 * and a subscription never fires the moment it is created.
 */
export function isDigestDue(sub: Schedule & { active: boolean; lastSentAt: Date | null; createdAt: Date }, now: Date, tz: string) {
  if (!sub.active) return false;
  const slot = lastScheduledYmd(sub, localYmd(now, tz));
  const baseline = localYmd(sub.lastSentAt ?? sub.createdAt, tz);
  return baseline < slot;
}

/** Days of activity a digest summarises. */
export const periodDaysFor = (f: ReportFrequency) => (f === "daily" ? 1 : f === "weekly" ? 7 : 30);

export const periodLabelFor = (f: ReportFrequency) => (f === "daily" ? "the last day" : f === "weekly" ? "the last 7 days" : "the last 30 days");

export function parseReportModules(json: string | null | undefined): ModuleKey[] {
  try {
    const v: unknown = JSON.parse(json ?? "[]");
    return Array.isArray(v) ? ALL_MODULES.filter((m) => v.includes(m)) : [];
  } catch {
    return [];
  }
}

export function describeSchedule(s: Schedule) {
  if (s.frequency === "daily") return "every day";
  if (s.frequency === "weekly") return `every ${WEEKDAYS[s.weekday] ?? "Monday"}`;
  return `on day ${s.dayOfMonth} of every month`;
}
