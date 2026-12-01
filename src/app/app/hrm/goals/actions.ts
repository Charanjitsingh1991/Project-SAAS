"use server";

import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { z } from "zod";
import { db, schema } from "@/db";
import { ctxOf, logActivity } from "@/lib/activity";
import type { FormState } from "@/lib/definitions";
import { formObject } from "@/lib/format";
import { isValidYmd } from "@/lib/hrm";
import { krProgress, validParent } from "@/lib/okrs";
import { CYCLE_RE } from "@/lib/performance";
import { requirePerformance, type PerfCtx } from "../performance/data";

const Num = z.coerce.number().refine(Number.isFinite, "Enter a number.");
const Ymd = z.string().refine(isValidYmd, "Enter a valid date.");
const Status = z.enum(schema.KR_STATUSES);
const optId = z.string().regex(/^\d+$/, "Invalid selection.").optional();

const ObjectiveSchema = z.object({
  title: z.string().trim().min(3, "Enter an objective (3+ characters).").max(200),
  description: z.string().max(2000).optional(),
  level: z.enum(schema.OBJECTIVE_LEVELS),
  departmentId: optId,
  ownerEmployeeId: optId,
  parentId: optId,
  cycle: z.string().trim().regex(CYCLE_RE, "Use a cycle like 2026-H2 or 2026-Q4."),
  dueDate: Ymd.optional(),
});

async function loadObjective(orgId: number, id: number) {
  if (!Number.isInteger(id)) return null;
  const [o] = await db.select().from(schema.objectives).where(and(eq(schema.objectives.id, id), eq(schema.objectives.orgId, orgId))).limit(1);
  return o ?? null;
}

/** HR manages everything; an employee manages objectives they own. */
const canEdit = (p: PerfCtx, o: { ownerEmployeeId: number | null }) => p.isHr || (!!p.me && o.ownerEmployeeId === p.me.id);

export async function createObjective(_: FormState, fd: FormData): Promise<FormState> {
  const p = await requirePerformance();
  const orgId = p.ws.org.id;
  const parsed = ObjectiveSchema.safeParse(formObject(fd));
  if (!parsed.success) return { errors: z.flattenError(parsed.error).fieldErrors };
  const v = parsed.data;
  if (!p.isHr && v.level !== "individual") return { errors: { level: ["You can create individual objectives only."] } };

  let ownerId = v.ownerEmployeeId ? Number(v.ownerEmployeeId) : null;
  if (!p.isHr) ownerId = p.me?.id ?? null;
  if (v.level === "individual" && !ownerId) return { errors: { ownerEmployeeId: ["Choose the owner."] } };
  if (ownerId) {
    const [e] = await db.select({ id: schema.employees.id }).from(schema.employees).where(and(eq(schema.employees.id, ownerId), eq(schema.employees.orgId, orgId))).limit(1);
    if (!e) return { errors: { ownerEmployeeId: ["Employee not found."] } };
  }
  let departmentId = v.level === "department" && v.departmentId ? Number(v.departmentId) : null;
  if (v.level === "department" && !departmentId) return { errors: { departmentId: ["Choose the department."] } };
  if (departmentId) {
    const [d] = await db.select({ id: schema.departments.id }).from(schema.departments).where(and(eq(schema.departments.id, departmentId), eq(schema.departments.orgId, orgId))).limit(1);
    if (!d) return { errors: { departmentId: ["Department not found."] } };
  }
  if (v.level === "company") departmentId = null;

  if (v.parentId) {
    const all = await db.select({ id: schema.objectives.id, parentId: schema.objectives.parentId, level: schema.objectives.level }).from(schema.objectives).where(eq(schema.objectives.orgId, orgId));
    if (!validParent(all, null, v.level, Number(v.parentId))) return { errors: { parentId: ["Align to a higher-level objective (company › department › individual)."] } };
  }

  const [row] = await db
    .insert(schema.objectives)
    .values({ orgId, title: v.title, description: v.description ?? null, level: v.level, departmentId, ownerEmployeeId: v.level === "company" ? null : ownerId, parentId: v.parentId ? Number(v.parentId) : null, cycle: v.cycle, dueDate: v.dueDate ?? null })
    .returning({ id: schema.objectives.id });
  await logActivity(ctxOf(p.ws), { module: "hrm", entityType: "objective", entityId: row.id, action: "created", summary: `Created ${v.level} objective "${v.title}" (${v.cycle})` });
  refresh();
  return { ok: true, message: "Objective added. Add key results to start tracking progress." };
}

export async function deleteObjective(fd: FormData) {
  const p = await requirePerformance();
  const o = await loadObjective(p.ws.org.id, Number(fd.get("id")));
  if (!o || !canEdit(p, o)) return;
  // Children keep existing but lose their alignment.
  await db.update(schema.objectives).set({ parentId: null }).where(and(eq(schema.objectives.orgId, p.ws.org.id), eq(schema.objectives.parentId, o.id)));
  await db.delete(schema.objectives).where(and(eq(schema.objectives.id, o.id), eq(schema.objectives.orgId, p.ws.org.id)));
  await logActivity(ctxOf(p.ws), { module: "hrm", entityType: "objective", entityId: o.id, action: "deleted", summary: `Deleted objective "${o.title}"` });
  refresh();
}

const KrSchema = z.object({
  objectiveId: z.string().regex(/^\d+$/),
  title: z.string().trim().min(3, "Enter the key result (3+ characters).").max(200),
  unit: z.string().trim().max(20).optional(),
  startValue: Num,
  targetValue: Num,
  currentValue: Num.optional(),
  ownerEmployeeId: optId,
  dueDate: Ymd.optional(),
});

export async function addKeyResult(_: FormState, fd: FormData): Promise<FormState> {
  const p = await requirePerformance();
  const orgId = p.ws.org.id;
  const parsed = KrSchema.safeParse(formObject(fd));
  if (!parsed.success) return { errors: z.flattenError(parsed.error).fieldErrors };
  const v = parsed.data;
  const obj = await loadObjective(orgId, Number(v.objectiveId));
  if (!obj || !canEdit(p, obj)) return { message: "Objective not found." };
  if (v.startValue === v.targetValue) return { errors: { targetValue: ["Target must differ from the starting value."] } };
  let ownerId = v.ownerEmployeeId ? Number(v.ownerEmployeeId) : (obj.ownerEmployeeId ?? null);
  if (!p.isHr && p.me) ownerId = ownerId && ownerId !== p.me.id ? p.me.id : ownerId;
  if (ownerId) {
    const [e] = await db.select({ id: schema.employees.id }).from(schema.employees).where(and(eq(schema.employees.id, ownerId), eq(schema.employees.orgId, orgId))).limit(1);
    if (!e) return { errors: { ownerEmployeeId: ["Employee not found."] } };
  }
  const current = v.currentValue ?? v.startValue;
  const [row] = await db
    .insert(schema.keyResults)
    .values({ orgId, objectiveId: obj.id, title: v.title, unit: v.unit ?? "", startValue: v.startValue, targetValue: v.targetValue, currentValue: current, ownerEmployeeId: ownerId, dueDate: v.dueDate ?? obj.dueDate })
    .returning({ id: schema.keyResults.id });
  await logActivity(ctxOf(p.ws), { module: "hrm", entityType: "key_result", entityId: row.id, action: "created", summary: `Added key result "${v.title}" to "${obj.title}" (${krProgress(v.startValue, v.targetValue, current)}%)` });
  refresh();
  return { ok: true, message: "Key result added." };
}

export async function deleteKeyResult(fd: FormData) {
  const p = await requirePerformance();
  const orgId = p.ws.org.id;
  const id = Number(fd.get("id"));
  if (!Number.isInteger(id)) return;
  const [kr] = await db.select().from(schema.keyResults).where(and(eq(schema.keyResults.id, id), eq(schema.keyResults.orgId, orgId))).limit(1);
  if (!kr) return;
  const obj = await loadObjective(orgId, kr.objectiveId);
  if (!obj || !canEdit(p, obj)) return;
  await db.delete(schema.keyResults).where(and(eq(schema.keyResults.id, kr.id), eq(schema.keyResults.orgId, orgId)));
  await logActivity(ctxOf(p.ws), { module: "hrm", entityType: "key_result", entityId: kr.id, action: "deleted", summary: `Deleted key result "${kr.title}"` });
  refresh();
}

/** Check-in: new value, status and a note. HR, the key result's owner, or the objective's owner. */
export async function checkInKeyResult(_: FormState, fd: FormData): Promise<FormState> {
  const p = await requirePerformance();
  const orgId = p.ws.org.id;
  const raw = formObject(fd);
  const [kr] = await db.select().from(schema.keyResults).where(and(eq(schema.keyResults.id, Number(raw.id)), eq(schema.keyResults.orgId, orgId))).limit(1);
  if (!kr) return { message: "Key result not found." };
  const obj = await loadObjective(orgId, kr.objectiveId);
  const allowed = p.isHr || (!!p.me && (kr.ownerEmployeeId === p.me.id || obj?.ownerEmployeeId === p.me.id));
  if (!obj || !allowed) return { message: "You can only check in on your own key results." };
  const parsed = z.object({ value: Num, status: Status, note: z.string().trim().max(500).optional() }).safeParse(raw);
  if (!parsed.success) return { errors: z.flattenError(parsed.error).fieldErrors };
  const v = parsed.data;
  await db.update(schema.keyResults).set({ currentValue: v.value, status: v.status }).where(and(eq(schema.keyResults.id, kr.id), eq(schema.keyResults.orgId, orgId)));
  await db.insert(schema.keyResultCheckins).values({ orgId, keyResultId: kr.id, value: v.value, status: v.status, note: v.note ?? null, authorUserId: p.ws.user.id });
  await logActivity(ctxOf(p.ws), { module: "hrm", entityType: "key_result", entityId: kr.id, action: "checkin", summary: `Check-in on "${kr.title}": ${kr.currentValue} → ${v.value} (${krProgress(kr.startValue, kr.targetValue, v.value)}%, ${v.status.replace("_", " ")})` });
  refresh();
  return { ok: true, message: `Updated — ${krProgress(kr.startValue, kr.targetValue, v.value)}% complete.` };
}
