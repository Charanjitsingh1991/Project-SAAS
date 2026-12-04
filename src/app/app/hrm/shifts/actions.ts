"use server";

import { and, eq, gte, inArray, lte, notInArray } from "drizzle-orm";
import { refresh } from "next/cache";
import { db, schema } from "@/db";
import { ctxOf, logActivity } from "@/lib/activity";
import type { FormState } from "@/lib/definitions";
import { addDaysYmd, formObject, todayYmd } from "@/lib/format";
import { isValidYmd } from "@/lib/hrm";
import { isOvernight, mondayOf, parseRosterCells, SHIFT_COLORS, validateShift, weekDates } from "@/lib/shifts";
import { recomputeMetrics, recomputeShiftHistory } from "@/lib/shifts-data";
import { requireWorkspace } from "@/lib/tenancy";

function shiftInput(raw: Record<string, string | undefined>) {
  const color = (SHIFT_COLORS as readonly string[]).includes(raw.color ?? "") ? raw.color! : "sky";
  const input = {
    name: (raw.name ?? "").trim(),
    startTime: raw.startTime ?? "",
    endTime: raw.endTime ?? "",
    breakMinutes: raw.breakMinutes === undefined ? 0 : Number(raw.breakMinutes),
    graceMinutes: raw.graceMinutes === undefined ? 0 : Number(raw.graceMinutes),
  };
  return { input, color, errors: validateShift(input) };
}

export async function createShift(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "hrm" });
  const { input, color, errors } = shiftInput(formObject(fd));
  if (Object.keys(errors).length) return { errors };
  const [dup] = await db.select({ id: schema.shifts.id }).from(schema.shifts).where(and(eq(schema.shifts.orgId, ws.org.id), eq(schema.shifts.name, input.name))).limit(1);
  if (dup) return { errors: { name: ["A shift with this name already exists."] } };
  const [row] = await db
    .insert(schema.shifts)
    .values({ orgId: ws.org.id, ...input, overnight: isOvernight(input.startTime, input.endTime), color })
    .returning({ id: schema.shifts.id });
  await logActivity(ctxOf(ws), { module: "hrm", entityType: "shift", entityId: row.id, action: "created", summary: `Created shift ${input.name} (${input.startTime}–${input.endTime})` });
  refresh();
  return { ok: true, message: "Shift added." };
}

export async function updateShift(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "hrm" });
  const raw = formObject(fd);
  const id = Number(raw.id);
  const [shift] = await db.select().from(schema.shifts).where(and(eq(schema.shifts.id, id), eq(schema.shifts.orgId, ws.org.id))).limit(1);
  if (!shift) return { message: "Shift not found." };
  const { input, color, errors } = shiftInput(raw);
  if (Object.keys(errors).length) return { errors };
  const [dup] = await db.select({ id: schema.shifts.id }).from(schema.shifts).where(and(eq(schema.shifts.orgId, ws.org.id), eq(schema.shifts.name, input.name))).limit(1);
  if (dup && dup.id !== shift.id) return { errors: { name: ["A shift with this name already exists."] } };
  await db
    .update(schema.shifts)
    .set({ ...input, overnight: isOvernight(input.startTime, input.endTime), color, active: raw.active === "on" })
    .where(and(eq(schema.shifts.id, shift.id), eq(schema.shifts.orgId, ws.org.id)));
  const changed = await recomputeShiftHistory(ws.org.id, shift.id, todayYmd());
  await logActivity(ctxOf(ws), { module: "hrm", entityType: "shift", entityId: shift.id, action: "updated", summary: `Updated shift ${input.name}` });
  refresh();
  return { ok: true, message: changed ? `Saved. ${changed} attendance record(s) recalculated.` : "Saved." };
}

export async function deleteShift(fd: FormData) {
  const ws = await requireWorkspace({ module: "hrm" });
  const id = Number(fd.get("id"));
  const [shift] = await db.select().from(schema.shifts).where(and(eq(schema.shifts.id, id), eq(schema.shifts.orgId, ws.org.id))).limit(1);
  if (!shift) return;
  await db.update(schema.employees).set({ defaultShiftId: null }).where(and(eq(schema.employees.orgId, ws.org.id), eq(schema.employees.defaultShiftId, shift.id)));
  await db.update(schema.attendance).set({ shiftId: null }).where(and(eq(schema.attendance.orgId, ws.org.id), eq(schema.attendance.shiftId, shift.id)));
  await db.delete(schema.shifts).where(and(eq(schema.shifts.id, shift.id), eq(schema.shifts.orgId, ws.org.id)));
  await logActivity(ctxOf(ws), { module: "hrm", entityType: "shift", entityId: shift.id, action: "deleted", summary: `Deleted shift ${shift.name}` });
  refresh();
}

/* ───── Weekly roster ───── */

const weekOf = (v: FormDataEntryValue | null) => {
  const s = String(v ?? "");
  return isValidYmd(s) ? mondayOf(s) : null;
};

/** Saves the planner grid. Only cells that actually changed are touched (and become drafts until published). */
export async function saveRoster(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "hrm" });
  const orgId = ws.org.id;
  const week = weekOf(fd.get("week"));
  if (!week) return { message: "Pick a valid week." };
  const dates = weekDates(week);
  const cells = parseRosterCells([...fd.entries()].filter((e): e is [string, string] => typeof e[1] === "string"), new Set(dates));

  const empIds = [...new Set(cells.map((c) => c.employeeId))];
  const shiftIds = [...new Set(cells.flatMap((c) => (typeof c.shiftId === "number" ? [c.shiftId] : [])))];
  const [emps, shiftRows, existing] = await Promise.all([
    empIds.length ? db.select({ id: schema.employees.id }).from(schema.employees).where(and(eq(schema.employees.orgId, orgId), inArray(schema.employees.id, empIds))) : [],
    shiftIds.length ? db.select({ id: schema.shifts.id }).from(schema.shifts).where(and(eq(schema.shifts.orgId, orgId), inArray(schema.shifts.id, shiftIds))) : [],
    db.select().from(schema.shiftAssignments).where(and(eq(schema.shiftAssignments.orgId, orgId), gte(schema.shiftAssignments.date, dates[0]), lte(schema.shiftAssignments.date, dates[6]))),
  ]);
  const validEmp = new Set(emps.map((e) => e.id));
  const validShift = new Set(shiftRows.map((s) => s.id));
  const current = new Map(existing.map((a) => [`${a.employeeId}|${a.date}`, a]));

  let changed = 0;
  for (const c of cells) {
    if (!validEmp.has(c.employeeId) || (typeof c.shiftId === "number" && !validShift.has(c.shiftId))) continue;
    const cur = current.get(`${c.employeeId}|${c.date}`);
    if (c.shiftId === "clear") {
      if (!cur) continue;
      await db.delete(schema.shiftAssignments).where(and(eq(schema.shiftAssignments.id, cur.id), eq(schema.shiftAssignments.orgId, orgId)));
    } else {
      if (cur && cur.shiftId === c.shiftId) continue;
      await db
        .insert(schema.shiftAssignments)
        .values({ orgId, employeeId: c.employeeId, date: c.date, shiftId: c.shiftId, published: false })
        .onConflictDoUpdate({ target: [schema.shiftAssignments.employeeId, schema.shiftAssignments.date], set: { shiftId: c.shiftId, published: false } });
    }
    changed += 1;
  }
  if (changed) await logActivity(ctxOf(ws), { module: "hrm", entityType: "roster", action: "saved", summary: `Saved roster for week of ${week} (${changed} change(s))` });
  refresh();
  return { ok: true, message: changed ? `Saved ${changed} change(s) as draft. Publish to make them live.` : "No changes." };
}

/** Replaces this week's roster with last week's, shifted by seven days (as a draft). */
export async function copyLastWeek(fd: FormData) {
  const ws = await requireWorkspace({ module: "hrm" });
  const orgId = ws.org.id;
  const week = weekOf(fd.get("week"));
  if (!week) return;
  const prev = addDaysYmd(week, -7);
  const prevDates = weekDates(prev);
  const [src, activeEmps] = await Promise.all([
    db.select().from(schema.shiftAssignments).where(and(eq(schema.shiftAssignments.orgId, orgId), gte(schema.shiftAssignments.date, prevDates[0]), lte(schema.shiftAssignments.date, prevDates[6]))),
    db.select({ id: schema.employees.id }).from(schema.employees).where(and(eq(schema.employees.orgId, orgId), notInArray(schema.employees.status, ["exited"]))),
  ]);
  const active = new Set(activeEmps.map((e) => e.id));
  const rows = src.filter((a) => active.has(a.employeeId)).map((a) => ({ orgId, employeeId: a.employeeId, date: addDaysYmd(a.date, 7), shiftId: a.shiftId, published: false }));
  const dates = weekDates(week);
  await db.delete(schema.shiftAssignments).where(and(eq(schema.shiftAssignments.orgId, orgId), gte(schema.shiftAssignments.date, dates[0]), lte(schema.shiftAssignments.date, dates[6])));
  for (let i = 0; i < rows.length; i += 100) await db.insert(schema.shiftAssignments).values(rows.slice(i, i + 100));
  await logActivity(ctxOf(ws), { module: "hrm", entityType: "roster", action: "copied", summary: `Copied roster of ${prev} to week of ${week} (${rows.length} entries)` });
  refresh();
}

/** Makes every roster entry of the week live and recalculates attendance variance for days already recorded. */
export async function publishWeek(fd: FormData) {
  const ws = await requireWorkspace({ module: "hrm" });
  const orgId = ws.org.id;
  const week = weekOf(fd.get("week"));
  if (!week) return;
  const dates = weekDates(week);
  await db
    .update(schema.shiftAssignments)
    .set({ published: true })
    .where(and(eq(schema.shiftAssignments.orgId, orgId), gte(schema.shiftAssignments.date, dates[0]), lte(schema.shiftAssignments.date, dates[6])));
  const changed = await recomputeMetrics(orgId, dates[0], dates[6]);
  await logActivity(ctxOf(ws), { module: "hrm", entityType: "roster", action: "published", summary: `Published roster for week of ${week}${changed ? ` (${changed} attendance record(s) recalculated)` : ""}` });
  refresh();
}
