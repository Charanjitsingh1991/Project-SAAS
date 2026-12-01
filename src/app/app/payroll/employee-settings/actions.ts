"use server";

import { refresh } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db";
import { ctxOf, logActivity } from "@/lib/activity";
import type { FormState } from "@/lib/definitions";
import { formObject } from "@/lib/format";
import { PENSION_SCHEMES, PENSION_SCHEME_LABELS } from "@/lib/payroll-pension-ae";
import { requireWorkspace } from "@/lib/tenancy";

const Id = z.coerce.number().int().positive();

async function employeeOf(orgId: number, id: number) {
  const [e] = await db
    .select()
    .from(schema.employees)
    .where(and(eq(schema.employees.id, id), eq(schema.employees.orgId, orgId)))
    .limit(1);
  return e ?? null;
}

/** UAE: choose the pension scheme for one employee; blank returns to the automatic suggestion. */
export async function setPensionScheme(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "payroll" });
  if (ws.org.country !== "AE") return { message: "Pension schemes apply to UAE workspaces." };
  const parsed = z.object({ employeeId: Id, scheme: z.enum([...PENSION_SCHEMES, ""]).optional() }).safeParse(formObject(fd));
  if (!parsed.success) return { errors: { scheme: ["Choose a valid scheme."] } };
  const emp = await employeeOf(ws.org.id, parsed.data.employeeId);
  if (!emp) return { message: "Employee not found." };
  const scheme = parsed.data.scheme || null;
  await db.update(schema.employees).set({ pensionScheme: scheme }).where(and(eq(schema.employees.id, emp.id), eq(schema.employees.orgId, ws.org.id)));
  await logActivity(ctxOf(ws), {
    module: "payroll",
    entityType: "employee",
    entityId: emp.id,
    action: "pension_scheme",
    summary: `Pension scheme for ${emp.name}: ${scheme ? PENSION_SCHEME_LABELS[scheme as keyof typeof PENSION_SCHEME_LABELS] : "automatic"}`,
  });
  refresh();
  return { ok: true, message: "Saved. Recalculate draft runs to apply it." };
}

/** India: set an employee's tax regime for a financial year (employees can also choose it themselves on their declaration). */
export async function setRegime(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "payroll" });
  if (ws.org.country !== "IN") return { message: "Tax regimes apply to India workspaces." };
  const parsed = z.object({ employeeId: Id, fy: z.coerce.number().int().min(2024).max(2100), regime: z.enum(["new", "old"]) }).safeParse(formObject(fd));
  if (!parsed.success) return { errors: { regime: ["Choose a regime."] } };
  const v = parsed.data;
  const emp = await employeeOf(ws.org.id, v.employeeId);
  if (!emp) return { message: "Employee not found." };
  await db
    .insert(schema.taxDeclarations)
    .values({ orgId: ws.org.id, employeeId: emp.id, fy: v.fy, regime: v.regime })
    .onConflictDoUpdate({ target: [schema.taxDeclarations.orgId, schema.taxDeclarations.employeeId, schema.taxDeclarations.fy], set: { regime: v.regime, updatedAt: new Date() } });
  await logActivity(ctxOf(ws), { module: "payroll", entityType: "tax_declaration", action: "regime", summary: `Tax regime for ${emp.name}, FY ${v.fy}: ${v.regime}` });
  refresh();
  return { ok: true, message: "Saved. Recalculate draft runs to apply it." };
}
