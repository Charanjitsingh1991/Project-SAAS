import Link from "next/link";
import { and, asc, eq, gte, lte } from "drizzle-orm";
import { Badge, Card, EmptyState, StatusBadge, type Tone } from "@/components/app/ui";
import { db, schema } from "@/db";
import { weekendOf } from "@/lib/countries";
import { addDaysYmd, formatDate } from "@/lib/format";
import { isWeekend } from "@/lib/hrm";
import { loadEmployeeOkrs } from "@/lib/okrs-data";
import { cycleOf } from "@/lib/performance";
import { resolveShiftId, weekDates, mondayOf } from "@/lib/shifts";
import { surveysForEmployee } from "@/lib/surveys-data";
import type { ActiveWorkspace } from "@/lib/tenancy";
import { KeyResultRow, Bar, type Viewer } from "../hrm/goals/_components/okr-parts";

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The employee's published roster for this week and next (plus the default shift on days without an entry). */
export async function MyRoster({ ws, emp, today }: { ws: ActiveWorkspace; emp: { id: number; defaultShiftId: number | null }; today: string }) {
  const orgId = ws.org.id;
  const monday = mondayOf(today);
  const dates = [...weekDates(monday), ...weekDates(addDaysYmd(monday, 7))];
  const [shifts, assigns, hols] = await Promise.all([
    db.select().from(schema.shifts).where(eq(schema.shifts.orgId, orgId)).orderBy(asc(schema.shifts.startTime)),
    db
      .select({ date: schema.shiftAssignments.date, shiftId: schema.shiftAssignments.shiftId })
      .from(schema.shiftAssignments)
      .where(and(eq(schema.shiftAssignments.orgId, orgId), eq(schema.shiftAssignments.employeeId, emp.id), eq(schema.shiftAssignments.published, true), gte(schema.shiftAssignments.date, dates[0]), lte(schema.shiftAssignments.date, dates[13]))),
    db.select({ date: schema.holidays.date, name: schema.holidays.name }).from(schema.holidays).where(and(eq(schema.holidays.orgId, orgId), eq(schema.holidays.optional, false), gte(schema.holidays.date, dates[0]), lte(schema.holidays.date, dates[13]))),
  ]);
  const shiftById = new Map(shifts.map((s) => [s.id, s]));
  const byDate = new Map(assigns.map((a) => [a.date, a]));
  const holiday = new Map(hols.map((h) => [h.date, h.name]));
  const weekend = weekendOf(ws.org);
  const rows = dates.map((d) => {
    const weekendDay = isWeekend(d, weekend);
    const id = resolveShiftId({ assignment: byDate.get(d), defaultShiftId: emp.defaultShiftId, weekend: weekendDay });
    const shift = id ? shiftById.get(id) : undefined;
    const note = holiday.get(d) ? `Holiday · ${holiday.get(d)}` : weekendDay && !byDate.has(d) ? "Weekend" : byDate.has(d) && !id ? "Day off" : null;
    return { date: d, shift, note };
  });
  const any = rows.some((r) => r.shift);

  return (
    <Card title="My roster">
      {!any ? (
        <EmptyState title="No shifts assigned">Your published roster for this and next week will appear here.</EmptyState>
      ) : (
        <ul className="divide-y divide-line text-sm">
          {rows.map((r) => (
            <li key={r.date} className={`flex items-center justify-between gap-3 py-1.5 ${r.date === today ? "font-medium" : ""}`}>
              <span className="w-28 shrink-0 text-ink-soft">
                {WD[new Date(`${r.date}T00:00:00Z`).getUTCDay()]} {formatDate(r.date)}
                {r.date === today && <span className="ml-1 text-signal">·today</span>}
              </span>
              {r.shift ? (
                <span className="flex items-center gap-2">
                  <Badge tone={r.shift.color as Tone}>{r.shift.name}</Badge>
                  <span className="font-mono text-xs">{r.shift.startTime}–{r.shift.endTime}{r.shift.overnight ? " (+1)" : ""}</span>
                </span>
              ) : (
                <span className="text-xs text-ink-mute">{r.note ?? "—"}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Open surveys addressed to the employee. */
export async function MySurveys({ orgId, emp, today }: { orgId: number; emp: { id: number; departmentId: number | null }; today: string }) {
  const list = await surveysForEmployee(orgId, emp, today);
  return (
    <Card title="Surveys">
      {list.length === 0 ? (
        <EmptyState title="Nothing to answer">Open surveys from your company appear here.</EmptyState>
      ) : (
        <ul className="divide-y divide-line text-sm">
          {list.map(({ survey, answered }) => (
            <li key={survey.id} className="flex items-center justify-between gap-3 py-2.5">
              <span>
                <span className="font-medium">{survey.title}</span>
                <span className="block text-xs text-ink-mute">
                  {survey.anonymous ? "Anonymous" : "Named"}
                  {survey.closesOn ? ` · closes ${formatDate(survey.closesOn)}` : ""}
                </span>
              </span>
              {answered ? (
                <Badge tone="mint">answered</Badge>
              ) : (
                <Link href={`/app/me/surveys/${survey.id}`} className="inline-flex h-8 items-center rounded-full bg-ink px-4 text-xs font-medium text-paper hover:bg-ink/85">
                  Take survey
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** The employee's objectives for the current cycle, with check-in forms. */
export async function MyOkrs({ orgId, empId, today }: { orgId: number; empId: number; today: string }) {
  const cycle = cycleOf(today);
  const objs = await loadEmployeeOkrs(orgId, empId, cycle);
  const viewer: Viewer = { isHr: false, meId: empId, today, people: [] };
  return (
    <Card title={`My goals & OKRs · ${cycle}`} actions={<Link href="/app/hrm/goals" className="text-sm text-ink-soft hover:text-ink">All goals →</Link>} className="mt-6">
      {objs.length === 0 ? (
        <EmptyState title="No objectives yet">Your manager or HR will align objectives with you, or add one from Goals &amp; OKRs.</EmptyState>
      ) : (
        <div className="space-y-5">
          {objs.map((o) => (
            <div key={o.id}>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
                <p className="font-medium">
                  {o.title} <span className="text-xs font-normal text-ink-mute capitalize">· {o.level}</span>
                </p>
                <span className="flex items-center gap-2">
                  {o.status && <StatusBadge value={o.progress >= 100 ? "done" : o.status} />}
                  <span className="w-32">
                    <Bar value={o.progress} />
                  </span>
                </span>
              </div>
              {o.krs.length > 0 && (
                <ul className="space-y-2">
                  {o.krs.map((kr) => (
                    <KeyResultRow key={kr.id} kr={kr} objective={o} viewer={viewer} />
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
