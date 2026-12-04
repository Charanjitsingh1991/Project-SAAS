"use server";

import { and, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { db, schema } from "@/db";
import { ctxOf, logActivity } from "@/lib/activity";
import { appOrigin } from "@/lib/url";
import { emailPortalLink, newPortalToken } from "@/lib/vendor-portal";
import { requireWorkspace } from "@/lib/tenancy";

const BASE = "/app/inventory";
const vendorUrl = (id: number, q = "") => `${BASE}/vendors/${id}${q}`;

async function loadVendor(orgId: number, id: number) {
  const [v] = await db
    .select()
    .from(schema.vendors)
    .where(and(eq(schema.vendors.id, id), eq(schema.vendors.orgId, orgId)))
    .limit(1);
  return v;
}

/** Create the vendor's portal link, or replace it (the old link stops working immediately). */
export async function generatePortalLink(formData: FormData) {
  const ws = await requireWorkspace({ module: "inventory" });
  const id = Number(formData.get("id"));
  const vendor = await loadVendor(ws.org.id, id);
  if (!vendor) redirect(`${BASE}/vendors`);
  await db
    .update(schema.vendors)
    .set({ portalToken: newPortalToken(), portalTokenAt: new Date() })
    .where(and(eq(schema.vendors.id, id), eq(schema.vendors.orgId, ws.org.id)));
  await logActivity(ctxOf(ws), {
    module: "inventory",
    entityType: "vendor",
    entityId: id,
    action: vendor.portalToken ? "portal_regenerated" : "portal_enabled",
    summary: `${vendor.portalToken ? "Regenerated" : "Enabled"} the supplier portal link for ${vendor.name}`,
  });
  redirect(vendorUrl(id, "?portal=ready"));
}

export async function disablePortalLink(formData: FormData) {
  const ws = await requireWorkspace({ module: "inventory" });
  const id = Number(formData.get("id"));
  const vendor = await loadVendor(ws.org.id, id);
  if (!vendor) redirect(`${BASE}/vendors`);
  await db
    .update(schema.vendors)
    .set({ portalToken: null, portalTokenAt: null })
    .where(and(eq(schema.vendors.id, id), eq(schema.vendors.orgId, ws.org.id)));
  await logActivity(ctxOf(ws), { module: "inventory", entityType: "vendor", entityId: id, action: "portal_disabled", summary: `Disabled the supplier portal for ${vendor.name}` });
  redirect(vendorUrl(id, "?portal=disabled"));
}

export async function emailPortalLinkAction(formData: FormData) {
  const ws = await requireWorkspace({ module: "inventory" });
  const id = Number(formData.get("id"));
  const vendor = await loadVendor(ws.org.id, id);
  if (!vendor) redirect(`${BASE}/vendors`);
  if (!vendor.portalToken) redirect(vendorUrl(id, `?portalError=${encodeURIComponent("Create the portal link first.")}`));
  const res = await emailPortalLink(ctxOf(ws), vendor, vendor.portalToken, await appOrigin(), ws.org.name);
  if (res.sent) await logActivity(ctxOf(ws), { module: "inventory", entityType: "vendor", entityId: id, action: "portal_emailed", summary: `Emailed the supplier portal link to ${vendor.name}` });
  redirect(vendorUrl(id, res.sent ? "?portal=emailed" : `?portalError=${encodeURIComponent(res.error ?? "Couldn't send the email.")}`));
}

/** Adopt the delivery date the vendor confirmed as the PO's expected date. */
export async function acceptVendorDate(formData: FormData) {
  const ws = await requireWorkspace({ module: "inventory" });
  const id = Number(formData.get("id"));
  const [po] = await db
    .select()
    .from(schema.purchaseOrders)
    .where(and(eq(schema.purchaseOrders.id, id), eq(schema.purchaseOrders.orgId, ws.org.id)))
    .limit(1);
  if (!po) redirect(`${BASE}/purchase-orders`);
  if (po.status === "ordered" && po.vendorExpectedDate) {
    await db.update(schema.purchaseOrders).set({ expectedDate: po.vendorExpectedDate }).where(eq(schema.purchaseOrders.id, id));
    await logActivity(ctxOf(ws), { module: "inventory", entityType: "purchase_order", entityId: id, action: "vendor_date_accepted", summary: `Accepted the vendor's delivery date for ${po.number}` });
  }
  redirect(`${BASE}/purchase-orders/${id}`);
}
