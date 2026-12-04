import Link from "next/link";
import { asc, eq } from "drizzle-orm";
import { Download } from "lucide-react";
import { Card, EmptyState, Stat, Table, Td, Th } from "@/components/app/ui";
import { db, schema } from "@/db";
import { loadAttendanceReport, REPORT_MAX_DAYS } from "@/lib/attendance-report";
import { daysBetween, todayYmd } from "@/lib/format";
import { isValidYmd } from "@/lib/hrm";
import { formatMinutes } from "@/lib/shifts";
import { cn } from "@/lib/utils";

type Params = { from?: string; to?: string; department?: string };

export async function ReportView({ orgId, params }: { orgId: number; params: Params }) {
  const today = todayYmd();
  const from = isValidYmd(params.from) ? params.from : `${today.slice(0, 7)}-01`;
  const to = isValidYmd(params.to) ? params.to : today;
  const deptId = Number(params.department) || null;
  const rangeError = to < from ? "The end date is before the start date." : daysBetween(from, to) > REPORT_MAX_DAYS ? "Pick a range of one year or less." : null;

  const [depts, rows] = await Promise.all([
    db.select({ id: schema.departments.id, name: schema.departments.name }).from(schema.departments).where(eq(schema.departments.orgId, orgId)).orderBy(asc(schema.departments.name)),
    rangeError ? Promise.resolve([]) : loadAttendanceReport(orgId, { from, to, departmentId: deptId }),
  ]);
  const total = rows.reduce(
    (a, r) => ({ lateDays: a.lateDays + r.lateDays, late: a.late + r.lateMinutes, early: a.early + r.earlyMinutes, ot: a.ot + r.overtimeMinutes, worked: a.worked + r.workedMinutes }),
    { lateDays: 0, late: 0, early: 0, ot: 0, worked: 0 },
  );
  const csv = `/api/attendance/report?from=${from}&to=${to}${deptId ? `&department=${deptId}` : ""}`;
  const inp = "h-9 rounded-full border border-line bg-paper/60 px-3 text-sm";

  return (
    <div className="space-y-6">
      <Card
        title="Attendance report"
        actions={
          !rangeError && (
            <Link href={csv} prefetch={false} className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line px-3 text-xs font-medium hover:border-ink">
              <Download className="size-3.5" /> Export CSV
            </Link>
          )
        }
      >
        <form method="get" className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="view" value="report" />
          <label className="text-xs text-ink-soft">
            <span className="mb-1 block">From</span>
            <input type="date" name="from" defaultValue={from} className={inp} />
          </label>
          <label className="text-xs text-ink-soft">
            <span className="mb-1 block">To</span>
            <input type="date" name="to" defaultValue={to} className={inp} />
          </label>
          <label className="text-xs text-ink-soft">
            <span className="mb-1 block">Department</span>
            <select name="department" defaultValue={deptId ?? ""} className={inp}>
              <option value="">All departments</option>
              {depts.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <button className="h-9 rounded-full border border-ink/20 px-4 text-sm hover:border-ink">Apply</button>
        </form>
        {rangeError && <p role="alert" className="mt-4 rounded-xl bg-signal/10 px-4 py-3 text-sm text-signal">{rangeError}</p>}
      </Card>

      {!rangeError && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label="Late arrivals" value={total.lateDays} hint={`${formatMinutes(total.late)} in total`} tone="butter" />
            <Stat label="Early leave" value={formatMinutes(total.early)} hint="Before shift end" tone="peach" />
            <Stat label="Overtime" value={formatMinutes(total.ot)} hint="Beyond shift end" tone="mint" />
            <Stat label="Hours worked" value={(total.worked / 60).toFixed(1)} hint={`${rows.length} employee(s)`} tone="sky" />
          </div>
          <Card>
            {rows.length === 0 ? (
              <EmptyState title="No employees match" />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <Th>Employee</Th>
                    <Th>Department</Th>
                    <Th className="text-right">Present</Th>
                    <Th className="text-right">Absent</Th>
                    <Th className="text-right">Leave</Th>
                    <Th className="text-right">Late (days)</Th>
                    <Th className="text-right">Late</Th>
                    <Th className="text-right">Early leave</Th>
                    <Th className="text-right">Overtime</Th>
                    <Th className="text-right">Worked</Th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.employeeId}>
                      <Td>
                        <Link href={`/app/hrm/${r.employeeId}?tab=attendance`} className="font-medium hover:underline">{r.name}</Link>
                        <span className="ml-2 font-mono text-[10px] text-ink-mute">{r.code}</span>
                      </Td>
                      <Td>{r.department ?? "—"}</Td>
                      <Td className="text-right tabular-nums">{r.present}</Td>
                      <Td className="text-right tabular-nums">{r.absent}</Td>
                      <Td className="text-right tabular-nums">{r.leave}</Td>
                      <Td className={cn("text-right tabular-nums", r.lateDays > 0 && "text-signal")}>{r.lateDays}</Td>
                      <Td className="text-right tabular-nums">{formatMinutes(r.lateMinutes)}</Td>
                      <Td className="text-right tabular-nums">{formatMinutes(r.earlyMinutes)}</Td>
                      <Td className="text-right tabular-nums">{formatMinutes(r.overtimeMinutes)}</Td>
                      <Td className="text-right tabular-nums">{formatMinutes(r.workedMinutes)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>
          <p className="text-xs text-ink-mute">
            Late and early leave are measured against each day&apos;s shift (after its grace period); overtime counts from 15 minutes past shift end. Days without a shift only contribute worked hours.
          </p>
        </>
      )}
    </div>
  );
}
