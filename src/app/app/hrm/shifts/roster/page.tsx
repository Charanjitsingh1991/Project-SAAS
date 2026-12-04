import type { Metadata } from "next";
import Link from "next/link";
import { and, asc, eq, gte, lte, ne } from "drizzle-orm";
import { ArrowLeft, Copy, Send } from "lucide-react";
import { ActionButton, ActionForm, SubmitButton } from "@/components/app/forms";
import { Card, EmptyState, PageHeader } from "@/components/app/ui";
import { db, schema } from "@/db";
import { weekendOf } from "@/lib/countries";
import { addDaysYmd, formatDate, todayYmd } from "@/lib/format";
import { isValidYmd, isWeekend } from "@/lib/hrm";
import { mondayOf, weekDates } from "@/lib/shifts";
import { requireWorkspace } from "@/lib/tenancy";
import { cn } from "@/lib/utils";
import { hrmTabs } from "../../tabs";
import { copyLastWeek, publishWeek, saveRoster } from "../actions";

export const metadata: Metadata = { title: "Weekly roster" };

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export default async function RosterPage({ searchParams }: { searchParams: Promise<{ week?: string }> }) {
  const ws = await requireWorkspace({ module: "hrm" });
  const orgId = ws.org.id;
  const sp = await searchParams;
  const today = todayYmd();
  const week = mondayOf(isValidYmd(sp.week) ? sp.week : today);
  const dates = weekDates(week);
  const weekend = weekendOf(ws.org);

  const [emps, shifts, assigns, hols] = await Promise.all([
    db
      .select({ id: schema.employees.id, name: schema.employees.name, code: schema.employees.code, defaultShiftId: schema.employees.defaultShiftId, joinDate: schema.employees.joinDate, status: schema.employees.status, exitDate: schema.employees.exitDate })
      .from(schema.employees)
      .where(and(eq(schema.employees.orgId, orgId), ne(schema.employees.status, "exited"), lte(schema.employees.joinDate, dates[6])))
      .orderBy(asc(schema.employees.name)),
    db.select().from(schema.shifts).where(eq(schema.shifts.orgId, orgId)).orderBy(asc(schema.shifts.startTime)),
    db.select().from(schema.shiftAssignments).where(and(eq(schema.shiftAssignments.orgId, orgId), gte(schema.shiftAssignments.date, dates[0]), lte(schema.shiftAssignments.date, dates[6]))),
    db.select().from(schema.holidays).where(and(eq(schema.holidays.orgId, orgId), eq(schema.holidays.optional, false), gte(schema.holidays.date, dates[0]), lte(schema.holidays.date, dates[6]))),
  ]);
  const cell = new Map(assigns.map((a) => [`${a.employeeId}|${a.date}`, a]));
  const shiftName = new Map(shifts.map((s) => [s.id, s]));
  const holiday = new Map(hols.map((h) => [h.date, h.name]));
  const drafts = assigns.filter((a) => !a.published).length;
  const live = assigns.length - drafts;
  const link = (w: string) => `/app/hrm/shifts/roster?week=${w}`;
  const nav = "rounded-full border border-line px-3 py-1 hover:border-ink";
  const usable = shifts.filter((s) => s.active);

  return (
    <>
      <PageHeader
        title="Weekly roster"
        description="Assign a shift per employee per day. Blank cells use the employee's default shift on working days. Save as draft, then publish."
        tabs={hrmTabs(ws, "shifts")}
        actions={
          <Link href="/app/hrm/shifts" className="inline-flex h-10 items-center gap-1.5 rounded-full border border-ink/20 px-4 text-sm hover:border-ink">
            <ArrowLeft className="size-4" /> Shifts
          </Link>
        }
      />
      {shifts.length === 0 ? (
        <Card>
          <EmptyState title="Create a shift first">
            <Link href="/app/hrm/shifts" className="underline">Add shifts</Link> before planning a roster.
          </EmptyState>
        </Card>
      ) : (
        <Card
          title={`${formatDate(dates[0])} – ${formatDate(dates[6])}`}
          actions={
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Link href={link(addDaysYmd(week, -7))} className={nav}>←</Link>
              <Link href={link(mondayOf(today))} className={nav}>This week</Link>
              <Link href={link(addDaysYmd(week, 7))} className={nav}>→</Link>
              <ActionButton action={copyLastWeek} fields={{ week }} confirm="Replace this week's roster with last week's?">
                <Copy className="size-3.5" /> Copy last week
              </ActionButton>
              <ActionButton action={publishWeek} fields={{ week }} className={drafts ? "bg-mint" : ""} confirm={drafts ? undefined : "Publish this week's roster again?"}>
                <Send className="size-3.5" /> Publish{drafts ? ` (${drafts} draft)` : ""}
              </ActionButton>
            </div>
          }
        >
          <p className="mb-4 text-sm text-ink-soft">
            {live} published · {drafts} draft. Only published entries affect attendance. Highlighted cells are unpublished drafts.
          </p>
          {emps.length === 0 ? (
            <EmptyState title="No employees to schedule" />
          ) : (
            <ActionForm action={saveRoster} resetOnSuccess={false}>
              <input type="hidden" name="week" value={week} />
              <div className="-mx-5 overflow-x-auto">
                <table className="min-w-full border-separate border-spacing-0 text-xs">
                  <thead>
                    <tr>
                      <th className="sticky left-0 z-10 min-w-44 border-b border-line bg-card px-4 py-2 text-left font-mono text-[11px] font-normal tracking-widest text-ink-mute uppercase">Employee</th>
                      {dates.map((d) => {
                        const off = isWeekend(d, weekend) || holiday.has(d);
                        return (
                          <th key={d} title={holiday.get(d)} className={cn("min-w-32 border-b border-line px-2 py-2 text-left font-normal", off && "bg-ink/5", d === today && "text-signal")}>
                            <span className="block font-mono text-[10px] tracking-wider text-ink-mute uppercase">{WD[new Date(`${d}T00:00:00Z`).getUTCDay()]}</span>
                            {Number(d.slice(8))}/{Number(d.slice(5, 7))}
                            {holiday.has(d) && <span className="block truncate text-[10px] text-ink-mute">{holiday.get(d)}</span>}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {emps.map((e) => (
                      <tr key={e.id}>
                        <td className="sticky left-0 z-10 border-b border-line/70 bg-card px-4 py-1.5">
                          <span className="font-medium">{e.name}</span>
                          <span className="block text-[10px] text-ink-mute">
                            {e.code} · default {e.defaultShiftId ? (shiftName.get(e.defaultShiftId)?.name ?? "—") : "none"}
                          </span>
                        </td>
                        {dates.map((d) => {
                          const a = cell.get(`${e.id}|${d}`);
                          const value = a ? (a.shiftId === null ? "off" : String(a.shiftId)) : "";
                          const off = isWeekend(d, weekend) || holiday.has(d);
                          return (
                            <td key={d} className={cn("border-b border-line/70 px-1.5 py-1", off && "bg-ink/5")}>
                              <select
                                name={`cell_${e.id}_${d}`}
                                defaultValue={value}
                                aria-label={`${e.name} on ${d}`}
                                className={cn("h-8 w-full rounded-lg border bg-paper/60 px-1.5 text-xs", a && !a.published ? "border-butter bg-butter/40" : "border-line")}
                              >
                                <option value="">{off ? "—" : "Default"}</option>
                                <option value="off">Day off</option>
                                {shifts
                                  .filter((s) => s.active || s.id === a?.shiftId)
                                  .map((s) => (
                                    <option key={s.id} value={s.id}>
                                      {s.name} {s.startTime}–{s.endTime}
                                    </option>
                                  ))}
                              </select>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="mt-4 flex items-center gap-3">
                <SubmitButton>Save roster</SubmitButton>
                <span className="text-xs text-ink-mute">{usable.length} active shift(s)</span>
              </div>
            </ActionForm>
          )}
        </Card>
      )}
    </>
  );
}
