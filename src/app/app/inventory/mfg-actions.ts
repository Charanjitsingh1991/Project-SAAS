"use server";

import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db, schema } from "@/db";
import { ctxOf, logActivity } from "@/lib/activity";
import type { FormState } from "@/lib/definitions";
import { formObject, toMinor } from "@/lib/format";
import { parseSerialList, serialListError } from "@/lib/inventory-batches";
import { cancelProductionOrder, completeProductionOrder, createProductionOrder, releaseProductionOrder, saveBom } from "@/lib/manufacturing";
import { requireWorkspace } from "@/lib/tenancy";

const BASE = "/app/inventory/manufacturing";
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a valid date.");
const fail = (e: z.ZodError): FormState => ({ errors: z.flattenError(e).fieldErrors, message: "Please fix the highlighted fields." });
const orderUrl = (id: number, q = "") => `${BASE}/orders/${id}${q}`;
const errQuery = (m: string) => `?error=${encodeURIComponent(m)}`;

/* ───────────── BOMs ───────────── */

const BomSchema = z.object({
  id: z.coerce.number().int().positive().optional(),
  productId: z.coerce.number().int().positive("Choose the finished product."),
  name: z.string().trim().min(1, "Name is required.").max(120),
  outputQty: z.coerce.number().positive("Output quantity must be above zero.").max(1_000_000),
  labour: z.string().optional(),
  overhead: z.string().optional(),
  notes: z.string().trim().max(1000).optional(),
  lines: z.string().min(2),
});
const BomLine = z.object({
  componentId: z.number("Select a component on every line.").int().positive("Select a component on every line."),
  quantity: z.number("Enter a quantity on every line.").positive("Quantities must be above zero."),
  scrapPct: z.number().min(0, "Scrap can't be negative.").max(100, "Scrap can't exceed 100%."),
});

export async function saveBomAction(_: FormState, formData: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "inventory" });
  const raw = formObject(formData);
  const parsed = BomSchema.safeParse(raw);
  if (!parsed.success) return fail(parsed.error);
  const d = parsed.data;
  let lines: unknown;
  try {
    lines = JSON.parse(d.lines);
  } catch {
    return { errors: { lines: ["Invalid lines."] }, message: "Invalid lines." };
  }
  const lp = z.array(BomLine).min(1, "Add at least one component.").safeParse(lines);
  if (!lp.success) {
    const message = lp.error.issues[0]?.message ?? "Check the components.";
    return { errors: { lines: [message] }, message };
  }
  const labour = toMinor(d.labour);
  const overhead = toMinor(d.overhead);
  if (Number.isNaN(labour) || labour < 0 || Number.isNaN(overhead) || overhead < 0) return { message: "Enter valid labour and overhead costs." };

  const res = await saveBom(ctxOf(ws), {
    id: d.id,
    productId: d.productId,
    name: d.name,
    outputQty: d.outputQty,
    labourCostPerUnit: labour,
    overheadCostPerUnit: overhead,
    notes: d.notes ?? null,
    active: raw.active === "on",
    lines: lp.data,
  });
  if ("error" in res) return { message: res.error };
  if (!d.id) redirect(`${BASE}/boms/${res.id}`);
  refresh();
  return { ok: true, message: "BOM saved." };
}

export async function deleteBom(formData: FormData) {
  const ws = await requireWorkspace({ module: "inventory" });
  const id = Number(formData.get("id"));
  const [bom] = await db
    .select()
    .from(schema.boms)
    .where(and(eq(schema.boms.id, id), eq(schema.boms.orgId, ws.org.id)))
    .limit(1);
  if (!bom) redirect(`${BASE}/boms`);
  const [used] = await db.select({ id: schema.productionOrders.id }).from(schema.productionOrders).where(eq(schema.productionOrders.bomId, id)).limit(1);
  if (used) redirect(`${BASE}/boms/${id}${errQuery("This BOM has production orders. Deactivate it instead.")}`);
  await db.delete(schema.boms).where(and(eq(schema.boms.id, id), eq(schema.boms.orgId, ws.org.id)));
  await logActivity(ctxOf(ws), { module: "inventory", entityType: "bom", entityId: id, action: "deleted", summary: `Deleted BOM ${bom.name}` });
  redirect(`${BASE}/boms`);
}

/* ───────────── Production orders ───────────── */

export async function createProductionOrderAction(_: FormState, formData: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "inventory" });
  const parsed = z
    .object({
      bomId: z.coerce.number().int().positive("Choose a BOM."),
      quantity: z.coerce.number().positive("Enter a quantity above zero.").max(10_000_000),
      warehouseId: z.coerce.number().int().positive("Choose a warehouse."),
      plannedDate: ymd.optional(),
      note: z.string().trim().max(500).optional(),
    })
    .safeParse(formObject(formData));
  if (!parsed.success) return fail(parsed.error);
  const res = await createProductionOrder(ctxOf(ws), parsed.data);
  if ("error" in res) return { message: res.error };
  redirect(orderUrl(res.id));
}

async function ownedOrder(orgId: number, id: number) {
  const [o] = await db
    .select({ id: schema.productionOrders.id })
    .from(schema.productionOrders)
    .where(and(eq(schema.productionOrders.id, id), eq(schema.productionOrders.orgId, orgId)))
    .limit(1);
  return !!o;
}

export async function releaseOrderAction(formData: FormData) {
  const ws = await requireWorkspace({ module: "inventory" });
  const id = Number(formData.get("id"));
  if (!(await ownedOrder(ws.org.id, id))) redirect(BASE);
  const err = await releaseProductionOrder(ctxOf(ws), id);
  redirect(orderUrl(id, err ? errQuery(err) : ""));
}

export async function cancelOrderAction(formData: FormData) {
  const ws = await requireWorkspace({ module: "inventory" });
  const id = Number(formData.get("id"));
  if (!(await ownedOrder(ws.org.id, id))) redirect(BASE);
  const err = await cancelProductionOrder(ctxOf(ws), id);
  redirect(orderUrl(id, err ? errQuery(err) : ""));
}

export async function completeOrderAction(formData: FormData) {
  const ws = await requireWorkspace({ module: "inventory" });
  const raw = formObject(formData);
  const id = Number(raw.id);
  const [order] = await db
    .select({ id: schema.productionOrders.id, quantity: schema.productionOrders.quantity, trackingMode: schema.products.trackingMode })
    .from(schema.productionOrders)
    .innerJoin(schema.products, eq(schema.productionOrders.productId, schema.products.id))
    .where(and(eq(schema.productionOrders.id, id), eq(schema.productionOrders.orgId, ws.org.id)))
    .limit(1);
  if (!order) redirect(BASE);

  const parsed = z.object({ batchNo: z.string().trim().max(60).optional(), mfgDate: ymd.optional(), expiryDate: ymd.optional(), serials: z.string().max(20000).optional() }).safeParse(raw);
  if (!parsed.success) redirect(orderUrl(id, errQuery("Pick valid dates.")));
  const d = parsed.data;
  if (d.mfgDate && d.expiryDate && d.expiryDate < d.mfgDate) redirect(orderUrl(id, errQuery("Expiry is before the manufacturing date.")));
  let serials: string[] | undefined;
  if (order.trackingMode === "serial" && d.serials) {
    serials = parseSerialList(d.serials);
    const problem = serialListError(serials, order.quantity);
    if (problem) redirect(orderUrl(id, errQuery(problem)));
  }

  const err = await completeProductionOrder(ctxOf(ws), id, { batchNo: d.batchNo, mfgDate: d.mfgDate, expiryDate: d.expiryDate, serials });
  redirect(orderUrl(id, err ? errQuery(err) : "?done=1"));
}
