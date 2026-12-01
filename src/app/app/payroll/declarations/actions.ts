"use server";

import { refresh } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db";
import { ctxOf, logActivity } from "@/lib/activity";
import type { FormState } from "@/lib/definitions";
import { formObject, todayYmd, toMinor } from "@/lib/format";
import { windowState } from "@/lib/payroll-declarations";
import { loadWindow } from "@/lib/payroll-tax-data";
import { AMOUNT_KEYS } from "@/lib/payroll-tax-in";
import { canUseModule, planModules, requireWorkspace, type ActiveWorkspace } from "@/lib/tenancy";

const Id = z.coerce.number().int().positive();
const Fy = z.coerce.number().int().min(2024).max(2100);
const Ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.");
const amount = z
  .string()
  .optional()
  .transform((v) => toMinor(v))
  .refine((v) => Number.isFinite(v) && v >= 0 && v <= 100_00_00_000 * 100, "Enter an amount of zero or more.");

const AmountShape = Object.fromEntries(AMOUNT_KEYS.map((k) => [k, amount])) as Record<(typeof AMOUNT_KEYS)[number], typeof amount>;

/** The caller must be a payroll user or the employee themselves; India workspaces only. */
async function authorize(employeeId: number) {
  const ws = await requireWorkspace();
  if (ws.org.country !== "IN") return { error: "Investment declarations apply to India workspaces." as const };
  const [emp] = await db
    .select()
    .from(schema.employees)
    .where(and(eq(schema.employees.id, employeeId), eq(schema.employees.orgId, ws.org.id)))
    .limit(1);
  if (!emp) return { error: "Employee not found." as const };
  const hr = canUseModule(ws as ActiveWorkspace, "payroll");
  if (!hr && !planModules(ws as ActiveWorkspace).includes("payroll")) return { error: "Payroll is not enabled for this workspace." as const };
  const self = emp.userId != null && emp.userId === ws.user.id;
  if (!hr && !self) return { error: "You can only edit your own declaration." as const };
  return { ws, emp, hr };
}

async function existing(orgId: number, employeeId: number, fy: number) {
  const [row] = await db
    .select()
    .from(schema.taxDeclarations)
    .where(and(eq(schema.taxDeclarations.orgId, orgId), eq(schema.taxDeclarations.employeeId, employeeId), eq(schema.taxDeclarations.fy, fy)))
    .limit(1);
  return row ?? null;
}

const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

export async function saveDeclaration(_: FormState, fd: FormData): Promise<FormState> {
  const raw = formObject(fd);
  const parsed = z
    .object({
      employeeId: Id,
      fy: Fy,
      regime: z.enum(["new", "old"]),
      rentCity: z.enum(["profile", "metro", "other"]).optional(),
      landlordPan: z.string().toUpperCase().regex(PAN, "Enter a valid PAN, e.g. ABCDE1234F.").optional(),
      ...AmountShape,
    })
    .safeParse(raw);
  if (!parsed.success) return { errors: z.flattenError(parsed.error).fieldErrors, values: Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => !!e[1])) };
  const v = parsed.data;
  const auth = await authorize(v.employeeId);
  if ("error" in auth) return { message: auth.error };
  const { ws, emp, hr } = auth;

  const row = await existing(ws.org.id, emp.id, v.fy);
  if (!hr) {
    const w = windowState(await loadWindow(ws.org.id, v.fy), todayYmd());
    if (!w.declareOpen) return { message: "The declaration window for this financial year is closed. Ask HR to update your declaration." };
    if (row && row.status !== "declared") return { message: row.status === "verified" ? "HR has verified your declaration; ask HR to reopen it to make changes." : "Proofs are already submitted; ask HR to return the declaration to make changes." };
  }
  if (v.rentPaid > 1_00_000 * 100 && !v.landlordPan) return { errors: { landlordPan: ["Landlord PAN is required when annual rent exceeds ₹1,00,000."] } };

  const declared = JSON.stringify({
    ...Object.fromEntries(AMOUNT_KEYS.map((k) => [k, v[k]])),
    selfSenior: raw.selfSenior === "on",
    parentsSenior: raw.parentsSenior === "on",
    rentMetro: v.rentCity === "metro" ? true : v.rentCity === "other" ? false : null,
    landlordPan: v.landlordPan ?? null,
  });
  if (row) {
    await db
      .update(schema.taxDeclarations)
      .set({ regime: v.regime, declared, updatedAt: new Date() })
      .where(and(eq(schema.taxDeclarations.id, row.id), eq(schema.taxDeclarations.orgId, ws.org.id)));
  } else {
    await db.insert(schema.taxDeclarations).values({ orgId: ws.org.id, employeeId: emp.id, fy: v.fy, regime: v.regime, declared });
  }
  await logActivity(ctxOf(ws), {
    module: "payroll",
    entityType: "tax_declaration",
    entityId: row?.id ?? null,
    action: row ? "updated" : "created",
    summary: `${hr && emp.userId !== ws.user.id ? "Updated" : "Submitted"} tax declaration (${v.regime} regime) for ${emp.name}, FY ${v.fy}-${String((v.fy + 1) % 100).padStart(2, "0")}`,
  });
  refresh();
  return { ok: true, message: "Declaration saved. TDS uses it from the next payroll run (draft runs pick it up when recalculated)." };
}

export async function submitProof(_: FormState, fd: FormData): Promise<FormState> {
  const parsed = z.object({ employeeId: Id, fy: Fy, proofNote: z.string().min(3, "Describe the proofs you are submitting.").max(1000) }).safeParse(formObject(fd));
  if (!parsed.success) return { errors: z.flattenError(parsed.error).fieldErrors };
  const v = parsed.data;
  const auth = await authorize(v.employeeId);
  if ("error" in auth) return { message: auth.error };
  const { ws, emp, hr } = auth;
  const row = await existing(ws.org.id, emp.id, v.fy);
  if (!row) return { message: "Save your declaration before submitting proofs." };
  if (row.status === "verified") return { message: "This declaration is already verified." };
  if (!hr && !windowState(await loadWindow(ws.org.id, v.fy), todayYmd()).proofOpen) return { message: "The proof submission window is not open for this financial year." };
  await db
    .update(schema.taxDeclarations)
    .set({ status: "proof_submitted", proofNote: v.proofNote, proofSubmittedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(schema.taxDeclarations.id, row.id), eq(schema.taxDeclarations.orgId, ws.org.id)));
  await logActivity(ctxOf(ws), { module: "payroll", entityType: "tax_declaration", entityId: row.id, action: "proof_submitted", summary: `Proofs submitted for ${emp.name}, FY ${v.fy}` });
  refresh();
  return { ok: true, message: "Proofs submitted. HR will verify the amounts." };
}

/** HR enters the amounts the proofs support and marks the declaration verified. */
export async function verifyDeclaration(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "payroll" });
  const parsed = z.object({ employeeId: Id, fy: Fy, hrNote: z.string().max(500).optional(), ...AmountShape }).safeParse(formObject(fd));
  if (!parsed.success) return { errors: z.flattenError(parsed.error).fieldErrors };
  const v = parsed.data;
  const row = await existing(ws.org.id, v.employeeId, v.fy);
  if (!row) return { message: "No declaration to verify." };
  await db
    .update(schema.taxDeclarations)
    .set({
      status: "verified",
      verified: JSON.stringify(Object.fromEntries(AMOUNT_KEYS.map((k) => [k, v[k]]))),
      hrNote: v.hrNote ?? null,
      verifiedAt: new Date(),
      verifiedBy: ws.user.id,
      updatedAt: new Date(),
    })
    .where(and(eq(schema.taxDeclarations.id, row.id), eq(schema.taxDeclarations.orgId, ws.org.id)));
  await logActivity(ctxOf(ws), { module: "payroll", entityType: "tax_declaration", entityId: row.id, action: "verified", summary: `Verified tax declaration, employee #${v.employeeId}, FY ${v.fy}` });
  refresh();
  return { ok: true, message: "Verified. The verified amounts now drive TDS for the remaining months." };
}

/** HR sends a declaration back to the employee (status returns to "declared"; verified amounts are cleared). */
export async function returnDeclaration(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "payroll" });
  const parsed = z.object({ employeeId: Id, fy: Fy, hrNote: z.string().min(3, "Tell the employee what to fix.").max(500) }).safeParse(formObject(fd));
  if (!parsed.success) return { errors: z.flattenError(parsed.error).fieldErrors };
  const v = parsed.data;
  const row = await existing(ws.org.id, v.employeeId, v.fy);
  if (!row) return { message: "No declaration found." };
  await db
    .update(schema.taxDeclarations)
    .set({ status: "declared", verified: "{}", hrNote: v.hrNote, verifiedAt: null, verifiedBy: null, updatedAt: new Date() })
    .where(and(eq(schema.taxDeclarations.id, row.id), eq(schema.taxDeclarations.orgId, ws.org.id)));
  await logActivity(ctxOf(ws), { module: "payroll", entityType: "tax_declaration", entityId: row.id, action: "returned", summary: `Returned tax declaration, employee #${v.employeeId}, FY ${v.fy}` });
  refresh();
  return { ok: true, message: "Returned to the employee." };
}

export async function saveWindow(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "payroll" });
  const parsed = z
    .object({ fy: Fy, declareFrom: Ymd, declareTo: Ymd, proofFrom: Ymd, proofTo: Ymd })
    .refine((v) => v.declareFrom <= v.declareTo, { path: ["declareTo"], message: "Must be on or after the start." })
    .refine((v) => v.proofFrom <= v.proofTo, { path: ["proofTo"], message: "Must be on or after the start." })
    .safeParse(formObject(fd));
  if (!parsed.success) return { errors: z.flattenError(parsed.error).fieldErrors };
  const { fy, ...w } = parsed.data;
  await db
    .insert(schema.taxDeclarationWindows)
    .values({ orgId: ws.org.id, fy, ...w })
    .onConflictDoUpdate({ target: [schema.taxDeclarationWindows.orgId, schema.taxDeclarationWindows.fy], set: w });
  await logActivity(ctxOf(ws), { module: "payroll", entityType: "tax_declaration_window", action: "updated", summary: `Set declaration windows for FY ${fy}` });
  refresh();
  return { ok: true, message: "Windows saved." };
}

