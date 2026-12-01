import "server-only";
import { and, asc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { foldPunches, hashSecret, MAX_PUNCHES_PER_REQUEST, type ParsedPunch } from "./biometric";
import { weekendOf } from "./countries";
import { addDaysYmd } from "./format";
import { activeModules, effectivePlan } from "./plans";
import { accessFor } from "./trial";
import { isWeekend } from "./hrm";
import { computeShiftMetrics, resolveShiftId, workedWithoutShift } from "./shifts";

type OrgLite = typeof schema.organizations.$inferSelect;
export type DeviceWithOrg = { device: typeof schema.attendanceDevices.$inferSelect; org: OrgLite };


/** Active device registered under this serial number (the ADMS protocol's only identifier). */
export async function deviceBySerial(sn: string): Promise<DeviceWithOrg | null> {
  const [row] = await db
    .select({ device: schema.attendanceDevices, org: schema.organizations })
    .from(schema.attendanceDevices)
    .innerJoin(schema.organizations, eq(schema.attendanceDevices.orgId, schema.organizations.id))
    .where(and(eq(schema.attendanceDevices.serialNumber, sn), eq(schema.attendanceDevices.active, true)))
    .limit(1);
  return row ?? null;
}

/** Active device whose Bearer secret matches (compared by SHA-256 through a unique index). */
export async function deviceBySecret(secret: string): Promise<DeviceWithOrg | null> {
  const [row] = await db
    .select({ device: schema.attendanceDevices, org: schema.organizations })
    .from(schema.attendanceDevices)
    .innerJoin(schema.organizations, eq(schema.attendanceDevices.orgId, schema.organizations.id))
    .where(and(eq(schema.attendanceDevices.secretHash, hashSecret(secret)), eq(schema.attendanceDevices.active, true)))
    .limit(1);
  return row ?? null;
}

export async function touchDevice(deviceId: number, ip: string | null, attlogStamp?: string | null) {
  await db
    .update(schema.attendanceDevices)
    .set({ lastSeenAt: new Date(), lastIp: ip, ...(attlogStamp ? { attlogStamp } : {}) })
    .where(eq(schema.attendanceDevices.id, deviceId));
}

export type IngestResult = { received: number; stored: number; duplicates: number; unmatched: number; daysUpdated: number };

/**
 * Stores raw punches (deduped per device + PIN + time), links them to employees by biometric ID and folds
 * the affected days into attendance. Punches whose PIN isn't mapped yet are kept and linked when the ID is assigned.
 */
export async function ingestPunches(dev: DeviceWithOrg, punches: ParsedPunch[], source: "adms" | "api" | "csv"): Promise<IngestResult> {
  const { device, org } = dev;
  const list = punches.slice(0, MAX_PUNCHES_PER_REQUEST);
  const pins = [...new Set(list.map((p) => p.pin))];
  const emps = pins.length
    ? await db
        .select({ id: schema.employees.id, biometricId: schema.employees.biometricId })
        .from(schema.employees)
        .where(and(eq(schema.employees.orgId, org.id), inArray(schema.employees.biometricId, pins)))
    : [];
  const byPin = new Map(emps.map((e) => [e.biometricId!, e.id]));

  let stored = 0;
  const touched = new Map<number, { from: string; to: string }>();
  for (let i = 0; i < list.length; i += 100) {
    const chunk = list.slice(i, i + 100);
    const inserted = await db
      .insert(schema.attendancePunches)
      .values(chunk.map((p) => ({ orgId: org.id, deviceId: device.id, pin: p.pin, employeeId: byPin.get(p.pin) ?? null, punchTime: p.time, state: p.state, verifyMode: p.verify, source })))
      .onConflictDoNothing()
      .returning({ pin: schema.attendancePunches.pin, time: schema.attendancePunches.punchTime, employeeId: schema.attendancePunches.employeeId });
    stored += inserted.length;
    for (const r of inserted) {
      if (!r.employeeId) continue;
      const d = r.time.slice(0, 10);
      const t = touched.get(r.employeeId);
      if (!t) touched.set(r.employeeId, { from: d, to: d });
      else {
        if (d < t.from) t.from = d;
        if (d > t.to) t.to = d;
      }
    }
  }

  let daysUpdated = 0;
  for (const [employeeId, range] of touched) daysUpdated += await refoldAttendance(org, [employeeId], range.from, range.to);
  const unmatched = list.filter((p) => !byPin.has(p.pin)).length;
  return { received: punches.length, stored, duplicates: list.length - stored, unmatched, daysUpdated };
}

/** Rebuilds daily attendance from raw punches for employees between two dates (inclusive). Returns days written. */
export async function refoldAttendance(org: OrgLite, employeeIds: number[], from: string, to: string): Promise<number> {
  if (!employeeIds.length) return 0;
  const weekend = weekendOf(org);
  const lo = addDaysYmd(from, -1);
  const hi = addDaysYmd(to, 1);
  const [emps, punches, shiftRows, assigns, existing] = await Promise.all([
    db.select({ id: schema.employees.id, defaultShiftId: schema.employees.defaultShiftId }).from(schema.employees).where(and(eq(schema.employees.orgId, org.id), inArray(schema.employees.id, employeeIds))),
    db
      .select({ employeeId: schema.attendancePunches.employeeId, time: schema.attendancePunches.punchTime })
      .from(schema.attendancePunches)
      .where(and(eq(schema.attendancePunches.orgId, org.id), inArray(schema.attendancePunches.employeeId, employeeIds), gte(schema.attendancePunches.punchTime, `${lo} 00:00:00`), lte(schema.attendancePunches.punchTime, `${hi} 23:59:59`)))
      .orderBy(asc(schema.attendancePunches.punchTime)),
    db.select().from(schema.shifts).where(eq(schema.shifts.orgId, org.id)),
    db
      .select({ employeeId: schema.shiftAssignments.employeeId, date: schema.shiftAssignments.date, shiftId: schema.shiftAssignments.shiftId })
      .from(schema.shiftAssignments)
      .where(and(eq(schema.shiftAssignments.orgId, org.id), inArray(schema.shiftAssignments.employeeId, employeeIds), eq(schema.shiftAssignments.published, true), gte(schema.shiftAssignments.date, lo), lte(schema.shiftAssignments.date, hi))),
    db
      .select()
      .from(schema.attendance)
      .where(and(eq(schema.attendance.orgId, org.id), inArray(schema.attendance.employeeId, employeeIds), gte(schema.attendance.date, from), lte(schema.attendance.date, to))),
  ]);
  const shiftById = new Map(shiftRows.map((s) => [s.id, s]));
  const assignKey = (e: number, d: string) => `${e}|${d}`;
  const assignMap = new Map(assigns.map((a) => [assignKey(a.employeeId, a.date), a]));
  const existingMap = new Map(existing.map((a) => [assignKey(a.employeeId, a.date), a]));
  const timesBy = new Map<number, string[]>();
  for (const p of punches) if (p.employeeId) (timesBy.get(p.employeeId) ?? timesBy.set(p.employeeId, []).get(p.employeeId)!).push(p.time);

  type Insert = typeof schema.attendance.$inferInsert;
  const rows: Insert[] = [];
  for (const emp of emps) {
    const shiftOn = (date: string) => {
      const id = resolveShiftId({ assignment: assignMap.get(assignKey(emp.id, date)), defaultShiftId: emp.defaultShiftId, weekend: isWeekend(date, weekend) });
      return id ? (shiftById.get(id) ?? null) : null;
    };
    for (const day of foldPunches(timesBy.get(emp.id) ?? [], shiftOn)) {
      if (day.date < from || day.date > to) continue;
      const ex = existingMap.get(assignKey(emp.id, day.date));
      if (ex?.leaveRequestId) continue;
      const status = ex && ex.status !== "absent" ? ex.status : "present";
      const shift = shiftOn(day.date);
      const counted = status === "present" || status === "wfh" || status === "half_day";
      const checkOut = day.checkOut ?? (ex?.source === "manual" ? ex.checkOut : null);
      const m = shift && counted ? computeShiftMetrics(shift, day.checkIn, checkOut) : null;
      const half = status === "half_day";
      rows.push({
        orgId: org.id,
        employeeId: emp.id,
        date: day.date,
        status,
        checkIn: day.checkIn,
        checkOut,
        note: ex?.note ?? null,
        leaveRequestId: null,
        source: "biometric",
        shiftId: m && shift ? shift.id : null,
        lateMinutes: m?.late ?? 0,
        earlyMinutes: half ? 0 : (m?.early ?? 0),
        overtimeMinutes: half ? 0 : (m?.overtime ?? 0),
        workedMinutes: counted ? (m ? m.worked : workedWithoutShift(day.checkIn, checkOut)) : null,
      });
    }
  }
  for (let i = 0; i < rows.length; i += 50) {
    await db
      .insert(schema.attendance)
      .values(rows.slice(i, i + 50))
      .onConflictDoUpdate({
        target: [schema.attendance.employeeId, schema.attendance.date],
        set: {
          status: sql`excluded.status`,
          checkIn: sql`excluded.check_in`,
          checkOut: sql`excluded.check_out`,
          source: sql`excluded.source`,
          shiftId: sql`excluded.shift_id`,
          lateMinutes: sql`excluded.late_minutes`,
          earlyMinutes: sql`excluded.early_minutes`,
          overtimeMinutes: sql`excluded.overtime_minutes`,
          workedMinutes: sql`excluded.worked_minutes`,
        },
      });
  }
  return rows.length;
}

/** After an employee's biometric ID is set/changed: link their waiting punches and fold them into attendance. */
export async function relinkPunches(orgId: number, employeeId: number, pin: string | null): Promise<number> {
  if (!pin) return 0;
  const linked = await db
    .update(schema.attendancePunches)
    .set({ employeeId })
    .where(and(eq(schema.attendancePunches.orgId, orgId), eq(schema.attendancePunches.pin, pin), isNull(schema.attendancePunches.employeeId)))
    .returning({ time: schema.attendancePunches.punchTime });
  if (!linked.length) return 0;
  const [org] = await db.select().from(schema.organizations).where(eq(schema.organizations.id, orgId)).limit(1);
  if (!org) return 0;
  const times = linked.map((l) => l.time.slice(0, 10)).sort();
  return refoldAttendance(org, [employeeId], times[0], times[times.length - 1]);
}

/** True when the workspace may use biometric sync: not locked out, and the plan + owner selection include HRM. */
export function hrmEnabledFor(org: OrgLite) {
  const access = accessFor(org);
  if (access.state === "locked") return false;
  return activeModules(effectivePlan(org, access.state === "trial"), org.enabledModules).includes("hrm");
}
