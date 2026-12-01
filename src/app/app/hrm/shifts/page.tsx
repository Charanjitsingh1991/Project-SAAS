import type { Metadata } from "next";
import Link from "next/link";
import { asc, eq, sql } from "drizzle-orm";
import { CalendarRange } from "lucide-react";
import { ActionButton, ActionForm, SubmitButton } from "@/components/app/forms";
import { Badge, Card, EmptyState, PageHeader, Table, Td, Th, type Tone } from "@/components/app/ui";
import { db, schema } from "@/db";
import { formatMinutes, shiftLength } from "@/lib/shifts";
import { requireWorkspace } from "@/lib/tenancy";
import { ShiftFields } from "../_components/shift-fields";
import { hrmTabs } from "../tabs";
import { createShift, deleteShift, updateShift } from "./actions";

export const metadata: Metadata = { title: "Shifts" };

export default async function ShiftsPage() {
  const ws = await requireWorkspace({ module: "hrm" });
  const orgId = ws.org.id;
  const [rows, counts] = await Promise.all([
    db.select().from(schema.shifts).where(eq(schema.shifts.orgId, orgId)).orderBy(asc(schema.shifts.startTime), asc(schema.shifts.name)),
    db
      .select({ shiftId: schema.employees.defaultShiftId, n: sql<number>`count(*)` })
      .from(schema.employees)
      .where(eq(schema.employees.orgId, orgId))
      .groupBy(schema.employees.defaultShiftId),
  ]);
  const onDefault = new Map(counts.map((c) => [c.shiftId, Number(c.n)]));

  return (
    <>
      <PageHeader
        title="Shifts & rosters"
        description="Define shifts, plan the week, and publish. Attendance is measured against the shift in force: late, early leave and overtime."
        tabs={hrmTabs(ws, "shifts")}
        actions={
          <Link href="/app/hrm/shifts/roster" className="inline-flex h-10 items-center gap-2 rounded-full bg-ink px-5 text-sm font-medium text-paper hover:bg-ink/85">
            <CalendarRange className="size-4" /> Weekly roster
          </Link>
        }
      />
      <div className="grid gap-6 xl:grid-cols-[1.7fr_1fr]">
        <div className="space-y-6">
          <Card title="Shift definitions">
            {rows.length === 0 ? (
              <EmptyState title="No shifts yet">Add your first shift, then set it as an employee&apos;s default shift or plan it in the roster.</EmptyState>
            ) : (
              <Table>
                <thead>
                  <tr>
                    <Th>Shift</Th>
                    <Th>Hours</Th>
                    <Th>Break</Th>
                    <Th>Grace</Th>
                    <Th className="text-right">Default for</Th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((s) => (
                    <tr key={s.id} className={s.active ? "" : "opacity-50"}>
                      <Td>
                        <Badge tone={s.color as Tone}>{s.name}</Badge>
                        {s.overnight && <span className="ml-2 text-xs text-ink-mute">overnight</span>}
                        {!s.active && <span className="ml-2 text-xs text-ink-mute">inactive</span>}
                      </Td>
                      <Td className="whitespace-nowrap">
                        {s.startTime}–{s.endTime} <span className="text-xs text-ink-mute">({formatMinutes(shiftLength(s.startTime, s.endTime))})</span>
                      </Td>
                      <Td>{s.breakMinutes}m</Td>
                      <Td>{s.graceMinutes}m</Td>
                      <Td className="text-right tabular-nums">{onDefault.get(s.id) ?? 0}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>
          {rows.length > 0 && (
            <Card title="Edit shifts">
              <div className="space-y-3">
                {rows.map((s) => (
                  <details key={s.id} className="rounded-xl border border-line px-4 py-3">
                    <summary className="cursor-pointer text-sm font-medium">
                      {s.name} <span className="font-normal text-ink-mute">{s.startTime}–{s.endTime}</span>
                    </summary>
                    <div className="mt-4 space-y-3">
                      <ActionForm action={updateShift} resetOnSuccess={false} className="space-y-3">
                        <input type="hidden" name="id" value={s.id} />
                        <ShiftFields s={s} />
                        <label className="flex items-center gap-2 text-sm">
                          <input type="checkbox" name="active" defaultChecked={s.active} className="size-4 accent-ink" /> Active (available in the roster)
                        </label>
                        <SubmitButton>Save changes</SubmitButton>
                      </ActionForm>
                      <ActionButton action={deleteShift} fields={{ id: s.id }} confirm={`Delete shift ${s.name}? Roster entries using it are removed.`}>
                        Delete shift
                      </ActionButton>
                    </div>
                  </details>
                ))}
              </div>
            </Card>
          )}
        </div>
        <Card title="Add a shift" className="h-fit">
          <ActionForm action={createShift} className="space-y-3">
            <ShiftFields />
            <SubmitButton>Add shift</SubmitButton>
          </ActionForm>
        </Card>
      </div>
    </>
  );
}
