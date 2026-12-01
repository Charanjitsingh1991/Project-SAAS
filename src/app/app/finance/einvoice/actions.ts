"use server";

import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { z } from "zod";
import { db, schema } from "@/db";
import { ctxOf, logActivity } from "@/lib/activity";
import type { FormState } from "@/lib/definitions";
import { LEGAL_ID_TYPES } from "@/lib/einvoice-ae";
import { validateIrpResponse } from "@/lib/einvoice-in";
import { formObject } from "@/lib/format";
import { requireWorkspace } from "@/lib/tenancy";

const FIX = "Please fix the highlighted fields.";
const optional = (max: number) => z.string().trim().max(max).optional();

const SettingsSchema = z.object({
  legalName: optional(100),
  tradeName: optional(100),
  addressLine1: optional(100),
  addressLine2: optional(100),
  city: optional(50),
  pincode: optional(10),
  phone: optional(20),
  email: z.union([z.literal(""), z.email("Invalid email.")]).optional(),
  legalIdType: z.union([z.literal(""), z.enum(LEGAL_ID_TYPES.map((t) => t.value) as [string, ...string[]])]).optional(),
  legalId: optional(40),
  legalAuthority: optional(100),
  iban: z
    .string()
    .trim()
    .transform((s) => s.replace(/\s+/g, "").toUpperCase())
    .refine((s) => !s || /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s), "Enter a valid IBAN.")
    .optional(),
});

/** Seller details that e-invoice exports need and the workspace record doesn't carry. */
export async function saveEinvoiceSettingsAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "finance" });
  const parsed = SettingsSchema.safeParse(formObject(fd));
  if (!parsed.success) return { errors: z.flattenError(parsed.error).fieldErrors, message: FIX };
  const v = parsed.data;
  if (ws.org.country === "IN" && v.pincode && !/^[1-9]\d{5}$/.test(v.pincode)) return { errors: { pincode: ["PIN code must be 6 digits."] }, message: FIX };
  const values = {
    legalName: v.legalName || null,
    tradeName: v.tradeName || null,
    addressLine1: v.addressLine1 || null,
    addressLine2: v.addressLine2 || null,
    city: v.city || null,
    pincode: v.pincode || null,
    phone: v.phone || null,
    email: v.email || null,
    legalIdType: v.legalIdType || null,
    legalId: v.legalId || null,
    legalAuthority: v.legalAuthority || null,
    iban: v.iban || null,
  };
  await db
    .insert(schema.einvoiceSettings)
    .values({ orgId: ws.org.id, ...values })
    .onConflictDoUpdate({ target: schema.einvoiceSettings.orgId, set: values });
  await logActivity(ctxOf(ws), { module: "finance", entityType: "einvoice", action: "settings", summary: "Updated e-invoice seller details" });
  refresh();
  return { ok: true, message: "E-invoice seller details saved." };
}

const IrpSchema = z.object({
  invoiceId: z.coerce.number().int().positive(),
  irn: optional(80),
  ackNo: optional(20),
  ackDate: optional(30),
  signedQr: optional(6000),
});

/** Store the IRN / Ack No / Ack date / signed QR that the IRP returned for an uploaded invoice (India). */
export async function saveIrpResponseAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "finance" });
  if (ws.org.country !== "IN") return { message: "IRN details apply to India workspaces." };
  const parsed = IrpSchema.safeParse(formObject(fd));
  if (!parsed.success) return { errors: z.flattenError(parsed.error).fieldErrors, message: FIX };
  const [inv] = await db.select().from(schema.invoices).where(and(eq(schema.invoices.id, parsed.data.invoiceId), eq(schema.invoices.orgId, ws.org.id))).limit(1);
  if (!inv) return { message: "Invoice not found." };
  if (inv.status === "draft" || inv.status === "void") return { message: "Only sent invoices can carry an IRN." };
  const res = validateIrpResponse(parsed.data, { number: inv.number, sellerGstin: ws.org.gstin, total: inv.baseTotal ?? inv.total });
  if (!res.ok) return { message: res.errors.join(" ") };
  await db
    .update(schema.invoices)
    .set({ irn: res.value.irn, irnAckNo: res.value.ackNo, irnAckDate: res.value.ackDate, irnSignedQr: res.value.signedQr || null })
    .where(and(eq(schema.invoices.id, inv.id), eq(schema.invoices.orgId, ws.org.id)));
  await logActivity(ctxOf(ws), { module: "finance", entityType: "invoice", entityId: inv.id, action: "irn", summary: `Stored IRN for ${inv.number}` });
  refresh();
  return { ok: true, message: "IRN details saved. The QR code now prints on the invoice." };
}

export async function clearIrpResponseAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "finance" });
  const p = z.object({ invoiceId: z.coerce.number().int().positive() }).safeParse(formObject(fd));
  if (!p.success) return { message: "Invalid invoice." };
  await db
    .update(schema.invoices)
    .set({ irn: null, irnAckNo: null, irnAckDate: null, irnSignedQr: null })
    .where(and(eq(schema.invoices.id, p.data.invoiceId), eq(schema.invoices.orgId, ws.org.id)));
  refresh();
  return { ok: true, message: "IRN details removed." };
}

/** Store the ASP's reference for a PINT AE invoice that was submitted outside the app (UAE). */
export async function saveAspReferenceAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "finance" });
  const p = z.object({ invoiceId: z.coerce.number().int().positive(), ref: z.string().trim().max(120) }).safeParse(formObject(fd));
  if (!p.success) return { errors: z.flattenError(p.error).fieldErrors, message: FIX };
  const res = await db
    .update(schema.invoices)
    .set({ einvoiceRef: p.data.ref || null })
    .where(and(eq(schema.invoices.id, p.data.invoiceId), eq(schema.invoices.orgId, ws.org.id)))
    .returning({ id: schema.invoices.id });
  if (!res.length) return { message: "Invoice not found." };
  refresh();
  return { ok: true, message: p.data.ref ? "ASP reference saved." : "ASP reference cleared." };
}
