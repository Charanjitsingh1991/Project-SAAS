import "server-only";
import { and, asc, eq, gte, lte } from "drizzle-orm";
import { db, schema } from "@/db";
import { summarizeReportRows, type ReportRow } from "./shifts";

export const REPORT_MAX_DAYS = 366;

/** Per-employee punctuality / overtime summary for a date range, optionally one department. Scoped to the workspace. */
export async function loadAttendanceReport(orgId: number, q: { from: string; to: string; departmentId?: number | null }): Promise<ReportRow[]> {
  const where = [eq(schema.employees.orgId, orgId), lte(schema.employees.joinDate, q.to)];
  if (q.departmentId) where.push(eq(schema.employees.departmentId, q.departmentId));
  const [emps, att] = await Promise.all([
    db
      .select({ id: schema.employees.id, code: schema.employees.code, name: schema.employees.name, status: schema.employees.status, exitDate: schema.employees.exitDate, department: schema.departments.name })
      .from(schema.employees)
      .leftJoin(schema.departments, eq(schema.employees.departmentId, schema.departments.id))
      .where(and(...where))
      .orderBy(asc(schema.employees.code)),
    db
      .select()
      .from(schema.attendance)
      .where(and(eq(schema.attendance.orgId, orgId), gte(schema.attendance.date, q.from), lte(schema.attendance.date, q.to))),
  ]);
  const byEmp = new Map<number, (typeof att)[number][]>();
  for (const a of att) (byEmp.get(a.employeeId) ?? byEmp.set(a.employeeId, []).get(a.employeeId)!).push(a);
  return emps
    .filter((e) => e.status !== "exited" || !e.exitDate || e.exitDate >= q.from)
    .map((e) => ({ employeeId: e.id, code: e.code, name: e.name, department: e.department, ...summarizeReportRows(byEmp.get(e.id) ?? []) }));
}
