import "server-only";
import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import { db, schema } from "@/db";
import { logActivity, type Ctx } from "./activity";
import { sendEmail, type EmailResult } from "./email";
import { addDaysYmd, formatDate, todayYmd } from "./format";
import { consume, recentHits, recordHit } from "./throttle";

/** 24 random bytes → 32 URL-safe characters (192 bits). */
export const PORTAL_TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;
export const newPortalToken = () => randomBytes(24).toString("base64url");

const WINDOW_MS = 10 * 60 * 1000;
const BAD_TOKEN_MAX = 20;
const ACTION_MAX = 30;

export type PortalContext = {
  vendor: { id: number; orgId: number; name: string; email: string | null };
  org: { name: string; currency: string };
};

/** Resolve a portal token. Malformed or unknown tokens return null; repeated misses from one IP are throttled. */
export async function resolvePortal(token: string, ip: string): Promise<{ portal: PortalContext | null; limited: boolean }> {
  const badKey = `vendor-portal:bad:${ip}`;
  if ((await recentHits(badKey, WINDOW_MS)) >= BAD_TOKEN_MAX) return { portal: null, limited: true };
  if (!PORTAL_TOKEN_RE.test(token)) {
    await recordHit(badKey);
    return { portal: null, limited: false };
  }
  const [row] = await db
    .select({
      id: schema.vendors.id,
      orgId: schema.vendors.orgId,
      name: schema.vendors.name,
      email: schema.vendors.email,
      orgName: schema.organizations.name,
      currency: schema.organizations.currency,
    })
    .from(schema.vendors)
    .innerJoin(schema.organizations, eq(schema.vendors.orgId, schema.organizations.id))
    .where(eq(schema.vendors.portalToken, token))
    .limit(1);
  if (!row) {
    await recordHit(badKey);
    return { portal: null, limited: false };
  }
  return { portal: { vendor: { id: row.id, orgId: row.orgId, name: row.name, email: row.email }, org: { name: row.orgName, currency: row.currency } }, limited: false };
}

/** Everything the vendor may see: its own non-draft purchase orders in this workspace. */
export async function portalOrders(portal: PortalContext) {
  const { vendor } = portal;
  const pos = await db
    .select({ po: schema.purchaseOrders, warehouse: schema.warehouses.name, address: schema.warehouses.address })
    .from(schema.purchaseOrders)
    .innerJoin(schema.warehouses, eq(schema.purchaseOrders.warehouseId, schema.warehouses.id))
    .where(and(eq(schema.purchaseOrders.orgId, vendor.orgId), eq(schema.purchaseOrders.vendorId, vendor.id), ne(schema.purchaseOrders.status, "draft")))
    .orderBy(desc(schema.purchaseOrders.id))
    .limit(100);
  if (!pos.length) return [];
  const ids = pos.map((p) => p.po.id);
  const [lines, shipments] = await Promise.all([
    db
      .select({ line: schema.purchaseOrderLines, name: schema.products.name, sku: schema.products.sku, unit: schema.products.unit })
      .from(schema.purchaseOrderLines)
      .innerJoin(schema.products, eq(schema.purchaseOrderLines.productId, schema.products.id))
      .where(and(eq(schema.purchaseOrderLines.orgId, vendor.orgId), inArray(schema.purchaseOrderLines.poId, ids)))
      .orderBy(asc(schema.purchaseOrderLines.id)),
    db
      .select()
      .from(schema.poShipments)
      .where(and(eq(schema.poShipments.orgId, vendor.orgId), eq(schema.poShipments.vendorId, vendor.id), inArray(schema.poShipments.poId, ids)))
      .orderBy(desc(schema.poShipments.id)),
  ]);
  return pos.map((p) => ({
    ...p,
    lines: lines.filter((l) => l.line.poId === p.po.id),
    shipments: shipments.filter((s) => s.poId === p.po.id),
  }));
}

/* ───────────── Vendor actions (public, token-authorised) ───────────── */

const ymdRe = /^\d{4}-\d{2}-\d{2}$/;
const portalCtx = (orgId: number): Ctx => ({ orgId, userId: null });

async function loadOwnPo(portal: PortalContext, poId: number) {
  const [po] = await db
    .select()
    .from(schema.purchaseOrders)
    .where(and(eq(schema.purchaseOrders.id, poId), eq(schema.purchaseOrders.orgId, portal.vendor.orgId), eq(schema.purchaseOrders.vendorId, portal.vendor.id), ne(schema.purchaseOrders.status, "draft")))
    .limit(1);
  return po;
}

async function recordEvent(portal: PortalContext, poNumber: string, poId: number, kind: (typeof schema.VENDOR_EVENT_KINDS)[number], message: string) {
  await db.insert(schema.vendorPortalEvents).values({ orgId: portal.vendor.orgId, poId, vendorId: portal.vendor.id, kind, message });
  await logActivity(portalCtx(portal.vendor.orgId), { module: "inventory", entityType: "purchase_order", entityId: poId, action: `vendor_${kind}`, summary: `${portal.vendor.name} (portal): ${message} — ${poNumber}` });
}

const clean = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);

async function allowed(portal: PortalContext, ip: string) {
  return consume(`vendor-portal:act:${portal.vendor.id}:${ip}`, ACTION_MAX, WINDOW_MS);
}

export type PortalResult = { ok: true; message: string } | { ok: false; message: string };
const fail = (message: string): PortalResult => ({ ok: false, message });

export async function acknowledgePo(portal: PortalContext, ip: string, poId: number): Promise<PortalResult> {
  if (!(await allowed(portal, ip))) return fail("Too many requests. Please try again in a few minutes.");
  const po = await loadOwnPo(portal, poId);
  if (!po) return fail("Purchase order not found.");
  if (po.status !== "ordered") return fail("This purchase order is no longer open.");
  if (po.vendorAcknowledgedAt) return { ok: true, message: "Already acknowledged." };
  await db.update(schema.purchaseOrders).set({ vendorAcknowledgedAt: new Date() }).where(eq(schema.purchaseOrders.id, po.id));
  await recordEvent(portal, po.number, po.id, "acknowledged", "Acknowledged the purchase order");
  return { ok: true, message: "Thanks — the purchase order is acknowledged." };
}

export async function updateDelivery(portal: PortalContext, ip: string, poId: number, input: { date?: unknown; notes?: unknown }): Promise<PortalResult> {
  if (!(await allowed(portal, ip))) return fail("Too many requests. Please try again in a few minutes.");
  const po = await loadOwnPo(portal, poId);
  if (!po) return fail("Purchase order not found.");
  if (po.status !== "ordered") return fail("This purchase order is no longer open.");
  const date = clean(input.date, 10);
  const notes = clean(input.notes, 1000);
  if (!date && !notes) return fail("Enter a delivery date or a note.");
  if (date) {
    if (!ymdRe.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) return fail("Pick a valid date.");
    if (date < todayYmd() || date > addDaysYmd(todayYmd(), 730)) return fail("The delivery date must be within the next two years.");
  }
  await db
    .update(schema.purchaseOrders)
    .set({ ...(date ? { vendorExpectedDate: date } : {}), ...(notes ? { vendorNotes: notes } : {}), vendorAcknowledgedAt: po.vendorAcknowledgedAt ?? new Date() })
    .where(eq(schema.purchaseOrders.id, po.id));
  if (date) await recordEvent(portal, po.number, po.id, "delivery_date", `Expected delivery ${formatDate(date)}${po.expectedDate && po.expectedDate !== date ? ` (requested ${formatDate(po.expectedDate)})` : ""}`);
  if (notes) await recordEvent(portal, po.number, po.id, "note", notes);
  return { ok: true, message: "Delivery details sent." };
}

export async function markShipped(
  portal: PortalContext,
  ip: string,
  poId: number,
  input: { carrier?: unknown; trackingNo?: unknown; note?: unknown; quantities: Record<number, unknown> },
): Promise<PortalResult> {
  if (!(await allowed(portal, ip))) return fail("Too many requests. Please try again in a few minutes.");
  const po = await loadOwnPo(portal, poId);
  if (!po) return fail("Purchase order not found.");
  if (po.status !== "ordered") return fail("This purchase order is no longer open.");
  const carrier = clean(input.carrier, 60);
  const trackingNo = clean(input.trackingNo, 80);
  const note = clean(input.note, 500);
  if (trackingNo && !/^[\w .\/#-]+$/.test(trackingNo)) return fail("The tracking number has unsupported characters.");

  const lines = await db.select().from(schema.purchaseOrderLines).where(eq(schema.purchaseOrderLines.poId, po.id));
  const items: { lineId: number; quantity: number }[] = [];
  for (const l of lines) {
    const raw = input.quantities[l.id];
    if (raw === undefined || raw === "" || raw === null) continue;
    const qty = Number(raw);
    if (!Number.isFinite(qty) || qty < 0) return fail("Shipped quantities must be positive numbers.");
    if (qty === 0) continue;
    const remaining = l.quantity - l.shippedQty;
    if (qty > remaining + 1e-9) return fail(`You can ship at most ${remaining} of an item (already shipped ${l.shippedQty}).`);
    items.push({ lineId: l.id, quantity: qty });
  }
  if (!items.length) return fail("Enter a shipped quantity for at least one item.");

  for (const it of items) {
    const l = lines.find((x) => x.id === it.lineId)!;
    await db
      .update(schema.purchaseOrderLines)
      .set({ shippedQty: l.shippedQty + it.quantity })
      .where(and(eq(schema.purchaseOrderLines.id, l.id), eq(schema.purchaseOrderLines.poId, po.id)));
  }
  await db.insert(schema.poShipments).values({
    orgId: po.orgId,
    poId: po.id,
    vendorId: portal.vendor.id,
    carrier: carrier || null,
    trackingNo: trackingNo || null,
    shippedOn: todayYmd(),
    items: JSON.stringify(items),
    note: note || null,
  });
  await db
    .update(schema.purchaseOrders)
    .set({ vendorAcknowledgedAt: po.vendorAcknowledgedAt ?? new Date() })
    .where(eq(schema.purchaseOrders.id, po.id));
  const units = items.reduce((s, i) => s + i.quantity, 0);
  await recordEvent(portal, po.number, po.id, "shipped", `Shipped ${units} unit${units === 1 ? "" : "s"}${carrier ? ` via ${carrier}` : ""}${trackingNo ? ` — tracking ${trackingNo}` : ""}`);
  return { ok: true, message: "Shipment recorded." };
}

/* ───────────── Workspace side ───────────── */

export function portalUrl(origin: string, token: string) {
  return `${origin.replace(/\/$/, "")}/vendor/${token}`;
}

/** Email the portal link to the vendor's address on file. */
export async function emailPortalLink(ctx: Ctx, vendor: { id: number; name: string; email: string | null }, token: string, origin: string, orgName: string): Promise<EmailResult> {
  if (!vendor.email) return { sent: false, error: "This vendor has no email address." };
  const res = await sendEmail({
    to: vendor.email,
    subject: `${orgName}: your supplier portal link`,
    paragraphs: [
      `Hello ${vendor.name},`,
      `${orgName} uses a supplier portal where you can see your purchase orders, acknowledge them, confirm delivery dates and share shipping details.`,
      "This link is private to you — please don't forward it.",
    ],
    action: { label: "Open supplier portal", url: portalUrl(origin, token) },
  });
  if (res.sent) {
    const [po] = await db
      .select({ id: schema.purchaseOrders.id })
      .from(schema.purchaseOrders)
      .where(and(eq(schema.purchaseOrders.orgId, ctx.orgId), eq(schema.purchaseOrders.vendorId, vendor.id)))
      .orderBy(desc(schema.purchaseOrders.id))
      .limit(1);
    if (po) await db.insert(schema.vendorPortalEvents).values({ orgId: ctx.orgId, poId: po.id, vendorId: vendor.id, kind: "link_emailed", message: `Portal link emailed to ${vendor.email}` });
  }
  return res;
}
