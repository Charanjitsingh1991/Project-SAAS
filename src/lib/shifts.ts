/** Pure shift / roster helpers (no server-only imports) so they can be unit-tested. Times are "HH:MM", dates "YYYY-MM-DD". */

export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const SHIFT_COLORS = ["mint", "butter", "sky", "peach", "lilac", "rose", "lime"] as const;

/** Time beyond shift end only counts as overtime from this many minutes onwards. */
export const OVERTIME_MIN_MINUTES = 15;

export type ShiftDef = { startTime: string; endTime: string; breakMinutes: number; graceMinutes: number };

export function toMinutes(hhmm: string) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

export function fromMinutes(total: number) {
  const t = ((Math.round(total) % 1440) + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

/** A shift whose end is earlier than its start runs past midnight. */
export const isOvernight = (startTime: string, endTime: string) => toMinutes(endTime) < toMinutes(startTime);

/** Scheduled length in minutes, including the break. */
export function shiftLength(startTime: string, endTime: string) {
  const d = toMinutes(endTime) - toMinutes(startTime);
  return d > 0 ? d : d + 1440;
}

/** "9h 30m" style duration. */
export function formatMinutes(n: number | null | undefined) {
  if (n === null || n === undefined) return "—";
  const m = Math.max(0, Math.round(n));
  const h = Math.floor(m / 60);
  return h ? (m % 60 ? `${h}h ${m % 60}m` : `${h}h`) : `${m}m`;
}

export type ShiftMetrics = { late: number; early: number; overtime: number; worked: number | null };

/**
 * Variance of an actual check-in/out against a shift, handling overnight shifts.
 * Once check-in passes start + grace the whole lateness counts (from shift start); leaving more than
 * `grace` minutes before the end counts as early leave; overtime starts at OVERTIME_MIN_MINUTES past the end.
 * Worked time is the span minus the break (only when the span is longer than the break).
 */
export function computeShiftMetrics(shift: ShiftDef, checkIn: string | null | undefined, checkOut: string | null | undefined): ShiftMetrics {
  const zero: ShiftMetrics = { late: 0, early: 0, overtime: 0, worked: null };
  if (!checkIn || !TIME_RE.test(checkIn)) return zero;
  const start = toMinutes(shift.startTime);
  const length = shiftLength(shift.startTime, shift.endTime);
  // Position relative to shift start, in (-12h, +12h] so a 00:30 arrival for a 22:00 shift reads as 150 minutes late.
  const relIn = ((((toMinutes(checkIn) - start + 720) % 1440) + 1440) % 1440) - 720;
  const late = relIn > shift.graceMinutes ? relIn : 0;
  if (!checkOut || !TIME_RE.test(checkOut)) return { ...zero, late };
  let relOut = (((toMinutes(checkOut) - start) % 1440) + 1440) % 1440;
  while (relOut <= relIn) relOut += 1440;
  const early = relOut < length - shift.graceMinutes ? length - relOut : 0;
  const over = relOut - length;
  const span = relOut - relIn;
  return {
    late,
    early,
    overtime: over >= OVERTIME_MIN_MINUTES ? over : 0,
    worked: span > shift.breakMinutes ? span - shift.breakMinutes : span,
  };
}

/** Worked minutes without any shift (plain check-out minus check-in). */
export function workedWithoutShift(checkIn: string | null | undefined, checkOut: string | null | undefined) {
  if (!checkIn || !checkOut || !TIME_RE.test(checkIn) || !TIME_RE.test(checkOut)) return null;
  const d = toMinutes(checkOut) - toMinutes(checkIn);
  return d >= 0 ? d : d + 1440;
}

/**
 * Shift in force for one employee on one date. A roster entry wins (null shift = day off); otherwise the
 * default shift applies on working days only.
 */
export function resolveShiftId(a: { assignment: { shiftId: number | null } | undefined; defaultShiftId: number | null; weekend: boolean }): number | null {
  if (a.assignment) return a.assignment.shiftId;
  return a.weekend ? null : a.defaultShiftId;
}

/** Monday on or before the given date. */
export function mondayOf(ymd: string) {
  const d = new Date(`${ymd}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}

export function weekDates(monday: string) {
  const base = new Date(`${monday}T00:00:00Z`);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(base);
    d.setUTCDate(d.getUTCDate() + i);
    return d.toISOString().slice(0, 10);
  });
}

export type ShiftInput = { name: string; startTime: string; endTime: string; breakMinutes: number; graceMinutes: number };

/** Field errors for a shift definition (empty object when valid). */
export function validateShift(s: ShiftInput): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  if (s.name.trim().length < 2) errors.name = ["Enter a shift name."];
  if (!TIME_RE.test(s.startTime)) errors.startTime = ["Enter a start time."];
  if (!TIME_RE.test(s.endTime)) errors.endTime = ["Enter an end time."];
  if (!errors.startTime && !errors.endTime && s.startTime === s.endTime) errors.endTime = ["End time must differ from start time."];
  if (!Number.isInteger(s.breakMinutes) || s.breakMinutes < 0 || s.breakMinutes > 240) errors.breakMinutes = ["Break must be 0–240 minutes."];
  if (!Number.isInteger(s.graceMinutes) || s.graceMinutes < 0 || s.graceMinutes > 120) errors.graceMinutes = ["Grace must be 0–120 minutes."];
  if (!errors.startTime && !errors.endTime && !errors.breakMinutes && s.breakMinutes >= shiftLength(s.startTime, s.endTime)) errors.breakMinutes = ["Break must be shorter than the shift."];
  return errors;
}

/** Roster cell values posted from the planner: "" = clear (fall back to default), "off" = day off, otherwise a shift id. */
export type RosterCell = { employeeId: number; date: string; shiftId: number | null | "clear" };

export function parseRosterCells(entries: Iterable<[string, string]>, validDates: ReadonlySet<string>): RosterCell[] {
  const out: RosterCell[] = [];
  for (const [key, value] of entries) {
    const m = /^cell_(\d+)_(\d{4}-\d{2}-\d{2})$/.exec(key);
    if (!m || !validDates.has(m[2])) continue;
    const employeeId = Number(m[1]);
    if (value === "") out.push({ employeeId, date: m[2], shiftId: "clear" });
    else if (value === "off") out.push({ employeeId, date: m[2], shiftId: null });
    else if (/^\d+$/.test(value)) out.push({ employeeId, date: m[2], shiftId: Number(value) });
  }
  return out;
}

/* ───── Attendance report ───── */

export type ReportRow = {
  employeeId: number;
  code: string;
  name: string;
  department: string | null;
  daysRecorded: number;
  present: number;
  absent: number;
  leave: number;
  lateDays: number;
  lateMinutes: number;
  earlyDays: number;
  earlyMinutes: number;
  overtimeMinutes: number;
  workedMinutes: number;
};

type ReportAtt = { status: string; lateMinutes: number; earlyMinutes: number; overtimeMinutes: number; workedMinutes: number | null };

export function summarizeReportRows(rows: readonly ReportAtt[]) {
  const s = { daysRecorded: rows.length, present: 0, absent: 0, leave: 0, lateDays: 0, lateMinutes: 0, earlyDays: 0, earlyMinutes: 0, overtimeMinutes: 0, workedMinutes: 0 };
  for (const r of rows) {
    if (r.status === "present" || r.status === "wfh") s.present += 1;
    else if (r.status === "half_day") s.present += 0.5;
    else if (r.status === "absent") s.absent += 1;
    else if (r.status === "leave") s.leave += 1;
    if (r.lateMinutes > 0) s.lateDays += 1;
    if (r.earlyMinutes > 0) s.earlyDays += 1;
    s.lateMinutes += r.lateMinutes;
    s.earlyMinutes += r.earlyMinutes;
    s.overtimeMinutes += r.overtimeMinutes;
    s.workedMinutes += r.workedMinutes ?? 0;
  }
  return s;
}

type CsvCell = string | number | boolean | null | undefined;

/** CSV text with formula-looking values neutralised (same rules as the shared export route). */
export function toCsv(rows: Record<string, CsvCell>[]) {
  if (!rows.length) return "";
  const headers = Object.keys(rows[0]);
  const esc = (v: CsvCell) => {
    if (v === null || v === undefined) return "";
    const s = String(v);
    const safe = /^[=+\-@]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return [headers.join(","), ...rows.map((r) => headers.map((h) => esc(r[h])).join(","))].join("\n");
}

export const reportCsvRows = (rows: readonly ReportRow[]) =>
  rows.map((r) => ({
    code: r.code,
    name: r.name,
    department: r.department,
    days_recorded: r.daysRecorded,
    present_days: r.present,
    absent_days: r.absent,
    leave_days: r.leave,
    late_days: r.lateDays,
    late_minutes: r.lateMinutes,
    early_leave_days: r.earlyDays,
    early_leave_minutes: r.earlyMinutes,
    overtime_minutes: r.overtimeMinutes,
    worked_hours: (r.workedMinutes / 60).toFixed(2),
  }));
