import "server-only";
import { and, eq, gte, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { db, schema } from "@/db";
import { weekendOf } from "./countries";
import { addDaysYmd } from "./format";
import { isWeekend } from "./hrm";
import { computeShiftMetrics, resolveShiftId, workedWithoutShift } from "./shifts";

export type ShiftRow = typeof schema.shifts.$inferSelect;

/** Shift in force for an employee on a date: published roster entry first, then the employee's default shift on working days. */
export async function effectiveShift(orgId: number, employeeId: number, date: string, weekend?: number[]): Promise<ShiftRow | null> {
  const [[emp], [assignment]] = await Promise.all([
    db
      .select({ defaultShiftId: schema.employees.defaultShiftId })
      .from(schema.employees)
      .where(and(eq(schema.employees.id, employeeId), eq(schema.employees.orgId, orgId)))
      .limit(1),
    db
      .select({ shiftId: schema.shiftAssignments.shiftId })
      .from(schema.shiftAssignments)
      .where(
        and(
          eq(schema.shiftAssignments.orgId, orgId),
          eq(schema.shiftAssignments.employeeId, employeeId),
          eq(schema.shiftAssignments.date, date),
          eq(schema.shiftAssignments.published, true),
        ),
      )
      .limit(1),
  ]);
  if (!emp) return null;
  let wk = weekend;
  if (!wk) {
    const [o] = await db.select({ weekendDays: schema.organizations.weekendDays, country: schema.organizations.country }).from(schema.organizations).where(eq(schema.organizations.id, orgId)).limit(1);
    wk = weekendOf(o ?? {});
  }
  const shiftId = resolveShiftId({ assignment, defaultShiftId: emp.defaultShiftId, weekend: isWeekend(date, wk) });
  if (!shiftId) return null;
  const [shift] = await db.select().from(schema.shifts).where(and(eq(schema.shifts.id, shiftId), eq(schema.shifts.orgId, orgId))).limit(1);
  return shift ?? null;
}

type Status = (typeof schema.ATTENDANCE_STATUSES)[number];

/** Shift id + late/early/overtime/worked minutes to store on an attendance row. */
export async function attendanceMetrics(orgId: number, employeeId: number, date: string, status: Status, checkIn: string | null | undefined, checkOut: string | null | undefined) {
  const none = { shiftId: null as number | null, lateMinutes: 0, earlyMinutes: 0, overtimeMinutes: 0, workedMinutes: null as number | null };
  if (!checkIn || (status !== "present" && status !== "wfh" && status !== "half_day")) return none;
  const shift = await effectiveShift(orgId, employeeId, date);
  if (!shift) return { ...none, workedMinutes: workedWithoutShift(checkIn, checkOut) };
  // Half-day rows are partial by definition: only lateness is meaningful.
  const m = computeShiftMetrics(shift, checkIn, checkOut);
  const half = status === "half_day";
  return { shiftId: shift.id, lateMinutes: m.late, earlyMinutes: half ? 0 : m.early, overtimeMinutes: half ? 0 : m.overtime, workedMinutes: m.worked };
}

/**
 * Re-derives shift + variance minutes for existing attendance rows in a date range (after a roster is published
 * or a shift definition changes). Rows without a check-in or with leave/absent/holiday status are left alone.
 */
export async function recomputeMetrics(orgId: number, from: string, to: string, onlyShiftId?: number): Promise<number> {
  const [[org], shiftRows, rows] = await Promise.all([
    db.select({ weekendDays: schema.organizations.weekendDays, country: schema.organizations.country }).from(schema.organizations).where(eq(schema.organizations.id, orgId)).limit(1),
    db.select().from(schema.shifts).where(eq(schema.shifts.orgId, orgId)),
    db
      .select()
      .from(schema.attendance)
      .where(
        and(
          eq(schema.attendance.orgId, orgId),
          gte(schema.attendance.date, from),
          lte(schema.attendance.date, to),
          isNotNull(schema.attendance.checkIn),
          inArray(schema.attendance.status, ["present", "wfh", "half_day"]),
          ...(onlyShiftId ? [eq(schema.attendance.shiftId, onlyShiftId)] : []),
        ),
      ),
  ]);
  if (!rows.length) return 0;
  const empIds = [...new Set(rows.map((r) => r.employeeId))];
  const [emps, assigns] = await Promise.all([
    db.select({ id: schema.employees.id, defaultShiftId: schema.employees.defaultShiftId }).from(schema.employees).where(and(eq(schema.employees.orgId, orgId), inArray(schema.employees.id, empIds))),
    db
      .select({ employeeId: schema.shiftAssignments.employeeId, date: schema.shiftAssignments.date, shiftId: schema.shiftAssignments.shiftId })
      .from(schema.shiftAssignments)
      .where(and(eq(schema.shiftAssignments.orgId, orgId), eq(schema.shiftAssignments.published, true), inArray(schema.shiftAssignments.employeeId, empIds), gte(schema.shiftAssignments.date, from), lte(schema.shiftAssignments.date, to))),
  ]);
  const weekend = weekendOf(org ?? {});
  const shiftById = new Map(shiftRows.map((s) => [s.id, s]));
  const defaults = new Map(emps.map((e) => [e.id, e.defaultShiftId]));
  const assignMap = new Map(assigns.map((a) => [`${a.employeeId}|${a.date}`, a]));
  let changed = 0;
  for (const r of rows) {
    const id = resolveShiftId({ assignment: assignMap.get(`${r.employeeId}|${r.date}`), defaultShiftId: defaults.get(r.employeeId) ?? null, weekend: isWeekend(r.date, weekend) });
    const shift = id ? shiftById.get(id) : undefined;
    const m = shift ? computeShiftMetrics(shift, r.checkIn, r.checkOut) : null;
    const half = r.status === "half_day";
    const next = {
      shiftId: shift?.id ?? null,
      lateMinutes: m?.late ?? 0,
      earlyMinutes: half ? 0 : (m?.early ?? 0),
      overtimeMinutes: half ? 0 : (m?.overtime ?? 0),
      workedMinutes: m ? m.worked : workedWithoutShift(r.checkIn, r.checkOut),
    };
    if (next.shiftId === r.shiftId && next.lateMinutes === r.lateMinutes && next.earlyMinutes === r.earlyMinutes && next.overtimeMinutes === r.overtimeMinutes && next.workedMinutes === r.workedMinutes) continue;
    await db.update(schema.attendance).set(next).where(and(eq(schema.attendance.id, r.id), eq(schema.attendance.orgId, orgId)));
    changed += 1;
  }
  return changed;
}

/** Attendance rows tied to a shift that changed: recompute across the last year. */
export const recomputeShiftHistory = (orgId: number, shiftId: number, today: string) => recomputeMetrics(orgId, addDaysYmd(today, -366), addDaysYmd(today, 1), shiftId);

/** Yesterday's attendance row when an overnight shift is still running (checked in, not out yet). */
export async function openOvernightRow(orgId: number, employeeId: number, today: string) {
  const [r] = await db
    .select({ a: schema.attendance })
    .from(schema.attendance)
    .innerJoin(schema.shifts, eq(schema.attendance.shiftId, schema.shifts.id))
    .where(
      and(
        eq(schema.attendance.orgId, orgId),
        eq(schema.attendance.employeeId, employeeId),
        eq(schema.attendance.date, addDaysYmd(today, -1)),
        isNotNull(schema.attendance.checkIn),
        isNull(schema.attendance.checkOut),
        eq(schema.shifts.orgId, orgId),
        eq(schema.shifts.overnight, true),
      ),
    )
    .limit(1);
  return r?.a ?? null;
}
