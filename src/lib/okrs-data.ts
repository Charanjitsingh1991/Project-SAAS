import "server-only";
import { and, asc, desc, eq, inArray, or } from "drizzle-orm";
import { db, schema } from "@/db";
import { buildObjectiveTree, krProgress, objectiveProgress, objectiveStatus, type KrStatus, type TreeNode } from "./okrs";

type Objective = typeof schema.objectives.$inferSelect;
type KeyResult = typeof schema.keyResults.$inferSelect;
export type KrView = KeyResult & { progress: number; ownerName: string | null; checkins: { id: number; value: number; status: KrStatus; note: string | null; createdAt: Date }[] };
export type ObjectiveView = Objective & { krs: KrView[]; progress: number; status: KrStatus | null; ownerName: string | null; departmentName: string | null };
export type ObjectiveNode = TreeNode<ObjectiveView>;

async function hydrate(orgId: number, objs: Objective[], krRows: KeyResult[]): Promise<ObjectiveView[]> {
  const empIds = [...new Set([...objs.flatMap((o) => (o.ownerEmployeeId ? [o.ownerEmployeeId] : [])), ...krRows.flatMap((k) => (k.ownerEmployeeId ? [k.ownerEmployeeId] : []))])];
  const [emps, depts, checkins] = await Promise.all([
    empIds.length ? db.select({ id: schema.employees.id, name: schema.employees.name }).from(schema.employees).where(and(eq(schema.employees.orgId, orgId), inArray(schema.employees.id, empIds))) : [],
    db.select({ id: schema.departments.id, name: schema.departments.name }).from(schema.departments).where(eq(schema.departments.orgId, orgId)),
    krRows.length
      ? db
          .select()
          .from(schema.keyResultCheckins)
          .where(and(eq(schema.keyResultCheckins.orgId, orgId), inArray(schema.keyResultCheckins.keyResultId, krRows.map((k) => k.id))))
          .orderBy(desc(schema.keyResultCheckins.createdAt), desc(schema.keyResultCheckins.id))
      : [],
  ]);
  const empName = new Map(emps.map((e) => [e.id, e.name]));
  const deptName = new Map(depts.map((d) => [d.id, d.name]));
  const history = new Map<number, KrView["checkins"]>();
  for (const c of checkins) {
    const list = history.get(c.keyResultId) ?? [];
    if (list.length < 5) list.push({ id: c.id, value: c.value, status: c.status, note: c.note, createdAt: c.createdAt });
    history.set(c.keyResultId, list);
  }
  const krsBy = new Map<number, KrView[]>();
  for (const k of krRows) {
    const view: KrView = { ...k, progress: krProgress(k.startValue, k.targetValue, k.currentValue), ownerName: k.ownerEmployeeId ? (empName.get(k.ownerEmployeeId) ?? null) : null, checkins: history.get(k.id) ?? [] };
    (krsBy.get(k.objectiveId) ?? krsBy.set(k.objectiveId, []).get(k.objectiveId)!).push(view);
  }
  return objs.map((o) => {
    const krs = krsBy.get(o.id) ?? [];
    return {
      ...o,
      krs,
      progress: objectiveProgress(krs.map((k) => k.progress)),
      status: objectiveStatus(krs.map((k) => k.status)),
      ownerName: o.ownerEmployeeId ? (empName.get(o.ownerEmployeeId) ?? null) : null,
      departmentName: o.departmentId ? (deptName.get(o.departmentId) ?? null) : null,
    };
  });
}

/** Aligned objectives roll their progress up from children when they have no key results of their own. */
function rollUp(nodes: ObjectiveNode[]): void {
  for (const n of nodes) {
    rollUp(n.children);
    if (!n.krs.length && n.children.length) n.progress = objectiveProgress([], n.children.map((c) => c.progress));
  }
}

/** Every objective of a cycle (or all cycles) as an alignment tree. */
export async function loadObjectiveTree(orgId: number, cycle?: string): Promise<{ tree: ObjectiveNode[]; flat: ObjectiveView[] }> {
  const objs = await db
    .select()
    .from(schema.objectives)
    .where(cycle ? and(eq(schema.objectives.orgId, orgId), eq(schema.objectives.cycle, cycle)) : eq(schema.objectives.orgId, orgId))
    .orderBy(asc(schema.objectives.id));
  const krRows = objs.length ? await db.select().from(schema.keyResults).where(and(eq(schema.keyResults.orgId, orgId), inArray(schema.keyResults.objectiveId, objs.map((o) => o.id)))).orderBy(asc(schema.keyResults.id)) : [];
  const flat = await hydrate(orgId, objs, krRows);
  const tree = buildObjectiveTree(flat);
  rollUp(tree);
  return { tree, flat };
}

/** Objectives an employee owns, plus other objectives in which they own a key result. */
export async function loadEmployeeOkrs(orgId: number, employeeId: number, cycle?: string): Promise<ObjectiveView[]> {
  const ownedKr = await db.select({ objectiveId: schema.keyResults.objectiveId }).from(schema.keyResults).where(and(eq(schema.keyResults.orgId, orgId), eq(schema.keyResults.ownerEmployeeId, employeeId)));
  const ids = [...new Set(ownedKr.map((k) => k.objectiveId))];
  const scope = ids.length ? or(eq(schema.objectives.ownerEmployeeId, employeeId), inArray(schema.objectives.id, ids)) : eq(schema.objectives.ownerEmployeeId, employeeId);
  const objs = await db
    .select()
    .from(schema.objectives)
    .where(and(eq(schema.objectives.orgId, orgId), scope, ...(cycle ? [eq(schema.objectives.cycle, cycle)] : [])))
    .orderBy(desc(schema.objectives.cycle), asc(schema.objectives.id));
  const krRows = objs.length ? await db.select().from(schema.keyResults).where(and(eq(schema.keyResults.orgId, orgId), inArray(schema.keyResults.objectiveId, objs.map((o) => o.id)))).orderBy(asc(schema.keyResults.id)) : [];
  return hydrate(orgId, objs, krRows);
}
