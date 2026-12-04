"use server";

import { and, eq, isNull, notInArray, sql } from "drizzle-orm";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { db, schema } from "@/db";
import { ctxOf, logActivity } from "@/lib/activity";
import { isValidYmd, isWeekend } from "@/lib/hrm";
import { authorizeDecision, decideRegularization, holidaySet, upsertAttendance } from "@/lib/hrm-data";
import { notifyRegularizationDecided } from "@/lib/notify";
import { effectiveShift } from "@/lib/shifts-data";
import { weekendOf } from "@/lib/countries";
import { requireWorkspace } from "@/lib/tenancy";

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
type Status = (typeof schema.ATTENDANCE_STATUSES)[number];

/** Daily register: set (or clear) one employee's status and check-in/out for a date. */
export async function saveAttendance(fd: FormData) {
  const ws = await requireWorkspace({ module: "hrm" });
  const orgId = ws.org.id;
  const employeeId = Number(fd.get("employeeId"));
  const date = String(fd.get("date") ?? "");
  const status = String(fd.get("status") ?? "");
  if (!isValidYmd(date)) return;
  const [emp] = await db
    .select({ id: schema.employees.id, name: schema.employees.name })
    .from(schema.employees)
    .where(and(eq(schema.employees.id, employeeId), eq(schema.employees.orgId, orgId)))
    .limit(1);
  if (!emp) return;

  if (!status) {
    await db
      .delete(schema.attendance)
      .where(and(eq(schema.attendance.orgId, orgId), eq(schema.attendance.employeeId, employeeId), eq(schema.attendance.date, date), isNull(schema.attendance.leaveRequestId)));
  } else if ((schema.ATTENDANCE_STATUSES as readonly string[]).includes(status)) {
    const inT = String(fd.get("checkIn") ?? "");
    const outT = String(fd.get("checkOut") ?? "");
    const checkIn = TIME.test(inT) ? inT : null;
    // Overnight shifts legitimately check out "earlier" than they checked in.
    const overnight = checkIn && outT && outT < checkIn ? (await effectiveShift(orgId, employeeId, date))?.overnight === true : false;
    const checkOut = TIME.test(outT) && (!checkIn || outT >= checkIn || overnight) ? outT : null;
    await upsertAttendance(orgId, employeeId, date, { status: status as Status, checkIn, checkOut });
    await logActivity(ctxOf(ws), { module: "hrm", entityType: "attendance", entityId: employeeId, action: "marked", summary: `Marked ${emp.name} ${status.replace("_", " ")} on ${date}` });
  }
  refresh();
}

/** Marks every active/notice employee without a record that day as present (skips weekends and holidays). */
export async function markAllPresent(fd: FormData) {
  const ws = await requireWorkspace({ module: "hrm" });
  const orgId = ws.org.id;
  const date = String(fd.get("date") ?? "");
  if (!isValidYmd(date) || isWeekend(date, weekendOf(ws.org)) || (await holidaySet(orgId, date, date)).has(date)) return;

  const [emps, marked] = await Promise.all([
    db
      .select({ id: schema.employees.id })
      .from(schema.employees)
      .where(and(eq(schema.employees.orgId, orgId), notInArray(schema.employees.status, ["exited"]), sql`${schema.employees.joinDate} <= ${date}`)),
    db.select({ employeeId: schema.attendance.employeeId }).from(schema.attendance).where(and(eq(schema.attendance.orgId, orgId), eq(schema.attendance.date, date))),
  ]);
  const done = new Set(marked.map((m) => m.employeeId));
  const todo = emps.filter((e) => !done.has(e.id));
  if (todo.length) {
    await db
      .insert(schema.attendance)
      .values(todo.map((e) => ({ orgId, employeeId: e.id, date, status: "present" as const })))
      .onConflictDoNothing();
    await logActivity(ctxOf(ws), { module: "hrm", entityType: "attendance", action: "bulk_present", summary: `Marked ${todo.length} employee(s) present on ${date}` });
  }
  refresh();
}

/** HR decision on a regularisation request (approve/reject with an optional note). */
export async function decideRegularizationAction(fd: FormData) {
  const ws = await requireWorkspace({ module: "hrm" });
  const decision = String(fd.get("decision"));
  if (decision !== "approve" && decision !== "reject") return;
  const id = Number(fd.get("id"));
  const back = (msg: string): never => redirect(`/app/hrm/attendance?view=requests&error=${encodeURIComponent(msg)}`);
  const [req] = await db
    .select({ employeeId: schema.attendanceRegularizations.employeeId })
    .from(schema.attendanceRegularizations)
    .where(and(eq(schema.attendanceRegularizations.id, id), eq(schema.attendanceRegularizations.orgId, ws.org.id)))
    .limit(1);
  if (!req) return back("Request not found.");
  const auth = await authorizeDecision(ws.org.id, ws.user, true, req.employeeId);
  if (!auth.ok) return back(auth.message);
  const res = await decideRegularization(ctxOf(ws), id, decision, { note: String(fd.get("note") ?? "") });
  if (!res.ok) return back(res.message);
  await notifyRegularizationDecided(ws.org.id, id);
  refresh();
}
