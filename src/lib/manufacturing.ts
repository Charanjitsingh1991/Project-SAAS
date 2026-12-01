import "server-only";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { logActivity, type Ctx } from "./activity";
import { todayYmd } from "./format";
import {
  assertNoCycle,
  availability,
  BomCycleError,
  directRequirements,
  explodeBom,
  indexBoms,
  productionCost,
  rollUpCost,
  type BomDef,
  type BomIndex,
} from "./inventory-bom";
import { postJournal } from "./ledger";
import { moveStock } from "./stock";

export const MFG_OVERHEAD_KEY = "mfg_overhead_absorbed";

/* ───────────── BOM loading ───────────── */

/** All BOMs of a workspace with their lines. */
export async function loadBoms(
  orgId: number,
  opts: { activeOnly?: boolean } = {},
): Promise<(BomDef & { name: string; active: boolean; notes: string | null })[]> {
  const conds = [eq(schema.boms.orgId, orgId)];
  if (opts.activeOnly) conds.push(eq(schema.boms.active, true));
  const rows = await db
    .select()
    .from(schema.boms)
    .where(and(...conds))
    .orderBy(schema.boms.id);
  if (!rows.length) return [];
  const lines = await db
    .select()
    .from(schema.bomLines)
    .where(
      and(
        eq(schema.bomLines.orgId, orgId),
        inArray(
          schema.bomLines.bomId,
          rows.map((r) => r.id),
        ),
      ),
    )
    .orderBy(schema.bomLines.id);
  return rows.map((b) => ({
    id: b.id,
    productId: b.productId,
    outputQty: b.outputQty,
    labourPerUnit: b.labourCostPerUnit,
    overheadPerUnit: b.overheadCostPerUnit,
    name: b.name,
    active: b.active,
    notes: b.notes,
    lines: lines.filter((l) => l.bomId === b.id).map((l) => ({ componentId: l.componentId, quantity: l.quantity, scrapPct: l.scrapPct })),
  }));
}

/** Active BOM per finished product (the newest wins when several are active). */
export async function activeBomIndex(orgId: number): Promise<BomIndex> {
  return indexBoms(await loadBoms(orgId, { activeOnly: true }));
}

/* ───────────── BOM maintenance ───────────── */

export type BomInput = {
  id?: number;
  productId: number;
  name: string;
  outputQty: number;
  labourCostPerUnit: number;
  overheadCostPerUnit: number;
  notes?: string | null;
  active: boolean;
  lines: { componentId: number; quantity: number; scrapPct: number }[];
};

/** Create or update a BOM. Returns an error message or the BOM id. */
export async function saveBom(ctx: Ctx, input: BomInput): Promise<{ error: string } | { id: number }> {
  if (!input.lines.length) return { error: "Add at least one component." };
  if (!(input.outputQty > 0)) return { error: "Output quantity must be above zero." };
  const ids = [...new Set([input.productId, ...input.lines.map((l) => l.componentId)])];
  const owned = await db
    .select({ id: schema.products.id, trackStock: schema.products.trackStock })
    .from(schema.products)
    .where(and(eq(schema.products.orgId, ctx.orgId), inArray(schema.products.id, ids)));
  if (owned.length !== ids.length) return { error: "One or more products are invalid." };
  if (!owned.find((p) => p.id === input.productId)?.trackStock) return { error: "The finished product must track stock." };
  if (input.lines.some((l) => l.componentId === input.productId)) return { error: "A product can't be a component of itself." };
  if (new Set(input.lines.map((l) => l.componentId)).size !== input.lines.length) return { error: "Each component can appear only once." };
  if (input.lines.some((l) => !(l.quantity > 0) || l.scrapPct < 0 || l.scrapPct > 100)) return { error: "Check component quantities and scrap %." };

  if (input.id) {
    const [existing] = await db
      .select({ id: schema.boms.id })
      .from(schema.boms)
      .where(and(eq(schema.boms.id, input.id), eq(schema.boms.orgId, ctx.orgId)))
      .limit(1);
    if (!existing) return { error: "BOM not found." };
  }

  // Cycle check against the other active BOMs plus this one.
  const others = (await loadBoms(ctx.orgId, { activeOnly: true })).filter((b) => b.id !== input.id && b.productId !== input.productId);
  const draft: BomDef = {
    id: input.id ?? 0,
    productId: input.productId,
    outputQty: input.outputQty,
    labourPerUnit: input.labourCostPerUnit,
    overheadPerUnit: input.overheadCostPerUnit,
    lines: input.lines,
  };
  try {
    assertNoCycle(indexBoms([...others, draft]), input.productId);
  } catch (e) {
    if (e instanceof BomCycleError) return { error: e.message };
    throw e;
  }

  const values = {
    productId: input.productId,
    name: input.name,
    outputQty: input.outputQty,
    labourCostPerUnit: input.labourCostPerUnit,
    overheadCostPerUnit: input.overheadCostPerUnit,
    active: input.active,
    notes: input.notes ?? null,
  };
  let bomId = input.id;
  if (bomId) {
    await db
      .update(schema.boms)
      .set(values)
      .where(and(eq(schema.boms.id, bomId), eq(schema.boms.orgId, ctx.orgId)));
    await db.delete(schema.bomLines).where(eq(schema.bomLines.bomId, bomId));
  } else {
    const [row] = await db
      .insert(schema.boms)
      .values({ orgId: ctx.orgId, ...values })
      .returning({ id: schema.boms.id });
    bomId = row.id;
  }
  await db
    .insert(schema.bomLines)
    .values(input.lines.map((l) => ({ orgId: ctx.orgId, bomId: bomId!, componentId: l.componentId, quantity: l.quantity, scrapPct: l.scrapPct })));
  // A product has one active BOM at a time.
  if (input.active) {
    await db
      .update(schema.boms)
      .set({ active: false })
      .where(and(eq(schema.boms.orgId, ctx.orgId), eq(schema.boms.productId, input.productId), sql`${schema.boms.id} <> ${bomId}`));
  }
  await logActivity(ctx, {
    module: "inventory",
    entityType: "bom",
    entityId: bomId,
    action: input.id ? "updated" : "created",
    summary: `${input.id ? "Updated" : "Created"} BOM ${input.name}`,
  });
  return { id: bomId };
}

/* ───────────── Availability & costing ───────────── */

async function levelsIn(orgId: number, warehouseId: number, productIds: number[]) {
  if (!productIds.length) return new Map<number, number>();
  const rows = await db
    .select({ productId: schema.stockLevels.productId, q: schema.stockLevels.quantity })
    .from(schema.stockLevels)
    .where(
      and(eq(schema.stockLevels.orgId, orgId), eq(schema.stockLevels.warehouseId, warehouseId), inArray(schema.stockLevels.productId, productIds)),
    );
  return new Map(rows.map((r) => [r.productId, r.q]));
}

/** Direct component availability for `qty` units of a BOM, plus the fully exploded raw-material view. */
export async function checkAvailability(orgId: number, bomId: number, qty: number, warehouseId: number) {
  const index = await activeBomIndex(orgId);
  const [bomRow] = await loadBoms(orgId).then((all) => all.filter((b) => b.id === bomId));
  if (!bomRow) throw new Error("BOM not found");
  // Evaluate this BOM even if it has since been deactivated.
  const effective = new Map(index).set(bomRow.productId, bomRow);
  const direct = directRequirements(bomRow, qty);
  const exploded = explodeBom(effective, bomRow.productId, qty);
  const ids = [...new Set([...direct.map((d) => d.componentId), ...exploded.raw.map((r) => r.componentId)])];
  const stock = await levelsIn(orgId, warehouseId, ids);
  const onHand = (pid: number) => stock.get(pid) ?? 0;
  const directRows = availability(direct, onHand, effective);
  const rawRows = availability(exploded.raw, onHand, effective);
  return { direct: directRows, raw: rawRows, tree: exploded.tree, ok: directRows.every((r) => r.shortage === 0) };
}

/** Standard roll-up cost of making `qty` units, valuing components at their current average cost. */
export async function bomRollUp(orgId: number, bomId: number, qty: number) {
  const all = await loadBoms(orgId);
  const bom = all.find((b) => b.id === bomId);
  if (!bom) throw new Error("BOM not found");
  const index = new Map(indexBoms(all.filter((b) => b.active))).set(bom.productId, bom);
  const prods = await db
    .select({ id: schema.products.id, cost: schema.products.costPrice })
    .from(schema.products)
    .where(eq(schema.products.orgId, orgId));
  const cost = new Map(prods.map((p) => [p.id, p.cost]));
  return rollUpCost(index, bom.productId, qty, (pid) => cost.get(pid) ?? 0);
}

/* ───────────── Production orders ───────────── */

async function nextOrderNumber(orgId: number) {
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)` })
    .from(schema.productionOrders)
    .where(eq(schema.productionOrders.orgId, orgId));
  return Number(n) + 1;
}

export type ProductionInput = {
  bomId: number;
  quantity: number;
  warehouseId: number;
  plannedDate?: string | null;
  note?: string | null;
  status?: "draft" | "released";
};

export async function createProductionOrder(ctx: Ctx, input: ProductionInput): Promise<{ error: string } | { id: number; number: string }> {
  if (!(input.quantity > 0)) return { error: "Quantity must be above zero." };
  const [bom] = await db
    .select()
    .from(schema.boms)
    .where(and(eq(schema.boms.id, input.bomId), eq(schema.boms.orgId, ctx.orgId)))
    .limit(1);
  if (!bom) return { error: "BOM not found." };
  if (!bom.active) return { error: "This BOM is inactive." };
  const [wh] = await db
    .select({ id: schema.warehouses.id })
    .from(schema.warehouses)
    .where(and(eq(schema.warehouses.id, input.warehouseId), eq(schema.warehouses.orgId, ctx.orgId)))
    .limit(1);
  if (!wh) return { error: "Choose a valid warehouse." };

  let seq = await nextOrderNumber(ctx.orgId);
  for (let attempt = 0; attempt < 6; attempt++, seq++) {
    const number = `MO-${String(seq).padStart(4, "0")}`;
    try {
      const [row] = await db
        .insert(schema.productionOrders)
        .values({
          orgId: ctx.orgId,
          number,
          bomId: bom.id,
          productId: bom.productId,
          warehouseId: input.warehouseId,
          quantity: input.quantity,
          status: "draft",
          plannedDate: input.plannedDate ?? null,
          note: input.note ?? null,
          createdBy: ctx.userId,
        })
        .returning({ id: schema.productionOrders.id });
      await logActivity(ctx, {
        module: "inventory",
        entityType: "production_order",
        entityId: row.id,
        action: "created",
        summary: `Created production order ${number}`,
      });
      return { id: row.id, number };
    } catch (e) {
      if (!String(e).includes("UNIQUE")) throw e;
    }
  }
  return { error: "Couldn't allocate an order number. Try again." };
}

async function loadOrder(orgId: number, id: number) {
  const [row] = await db
    .select()
    .from(schema.productionOrders)
    .where(and(eq(schema.productionOrders.id, id), eq(schema.productionOrders.orgId, orgId)))
    .limit(1);
  return row;
}

/** draft → released: freezes the component requirements from the BOM as it is now. */
export async function releaseProductionOrder(ctx: Ctx, id: number): Promise<string | null> {
  const order = await loadOrder(ctx.orgId, id);
  if (!order) return "Production order not found.";
  if (order.status !== "draft") return "Only draft orders can be released.";
  const bom = (await loadBoms(ctx.orgId)).find((b) => b.id === order.bomId);
  if (!bom || !bom.lines.length) return "The BOM has no components.";
  const [claimed] = await db
    .update(schema.productionOrders)
    .set({ status: "released", releasedAt: new Date() })
    .where(and(eq(schema.productionOrders.id, id), eq(schema.productionOrders.status, "draft")))
    .returning({ id: schema.productionOrders.id });
  if (!claimed) return "Only draft orders can be released.";
  await db.delete(schema.productionOrderLines).where(eq(schema.productionOrderLines.orderId, id));
  await db
    .insert(schema.productionOrderLines)
    .values(
      directRequirements(bom, order.quantity).map((r) => ({ orgId: ctx.orgId, orderId: id, componentId: r.componentId, requiredQty: r.quantity })),
    );
  await logActivity(ctx, {
    module: "inventory",
    entityType: "production_order",
    entityId: id,
    action: "released",
    summary: `Released ${order.number}`,
  });
  return null;
}

export async function cancelProductionOrder(ctx: Ctx, id: number): Promise<string | null> {
  const order = await loadOrder(ctx.orgId, id);
  if (!order) return "Production order not found.";
  if (order.status !== "draft" && order.status !== "released") return "Only draft or released orders can be cancelled.";
  await db
    .update(schema.productionOrders)
    .set({ status: "cancelled" })
    .where(and(eq(schema.productionOrders.id, id), eq(schema.productionOrders.orgId, ctx.orgId)));
  await logActivity(ctx, {
    module: "inventory",
    entityType: "production_order",
    entityId: id,
    action: "cancelled",
    summary: `Cancelled ${order.number}`,
  });
  return null;
}

async function overheadAccountId(orgId: number) {
  const [found] = await db
    .select({ id: schema.accounts.id })
    .from(schema.accounts)
    .where(and(eq(schema.accounts.orgId, orgId), eq(schema.accounts.systemKey, MFG_OVERHEAD_KEY)))
    .limit(1);
  if (found) return found.id;
  const used = new Set(
    (await db.select({ code: schema.accounts.code }).from(schema.accounts).where(eq(schema.accounts.orgId, orgId))).map((a) => a.code),
  );
  let code = 5900;
  while (used.has(String(code))) code++;
  const [row] = await db
    .insert(schema.accounts)
    .values({ orgId, code: String(code), name: "Manufacturing overhead absorbed", type: "expense", systemKey: MFG_OVERHEAD_KEY })
    .returning({ id: schema.accounts.id });
  return row.id;
}

export type CompleteOptions = { batchNo?: string; mfgDate?: string | null; expiryDate?: string | null; serials?: string[]; date?: string };

/**
 * released → completed. Consumes the frozen components (issues with FEFO/serial allocation), receives the finished
 * good at rolled-up actual cost and posts labour/overhead absorbed (Dr inventory, Cr manufacturing overhead absorbed).
 */
export async function completeProductionOrder(ctx: Ctx, id: number, opts: CompleteOptions = {}): Promise<string | null> {
  const order = await loadOrder(ctx.orgId, id);
  if (!order) return "Production order not found.";
  if (order.status !== "released")
    return order.status === "completed" ? "This order is already completed." : "Release the order before completing it.";
  const [bom] = await db
    .select()
    .from(schema.boms)
    .where(and(eq(schema.boms.id, order.bomId), eq(schema.boms.orgId, ctx.orgId)))
    .limit(1);
  if (!bom) return "The BOM no longer exists.";
  const [finished] = await db
    .select()
    .from(schema.products)
    .where(and(eq(schema.products.id, order.productId), eq(schema.products.orgId, ctx.orgId)))
    .limit(1);
  if (!finished) return "The finished product no longer exists.";

  const lines = await db
    .select()
    .from(schema.productionOrderLines)
    .where(eq(schema.productionOrderLines.orderId, id))
    .orderBy(schema.productionOrderLines.id);
  if (!lines.length) return "The order has no components.";
  const comps = await db
    .select()
    .from(schema.products)
    .where(
      and(
        eq(schema.products.orgId, ctx.orgId),
        inArray(
          schema.products.id,
          lines.map((l) => l.componentId),
        ),
      ),
    );
  const compById = new Map(comps.map((p) => [p.id, p]));
  const stock = await levelsIn(
    ctx.orgId,
    order.warehouseId,
    lines.map((l) => l.componentId),
  );
  const short = lines.filter((l) => compById.get(l.componentId)?.trackStock && (stock.get(l.componentId) ?? 0) + 1e-9 < l.requiredQty);
  if (short.length) {
    return `Not enough stock: ${short
      .slice(0, 3)
      .map((l) => `${compById.get(l.componentId)!.sku} (need ${l.requiredQty}, have ${Math.max(0, stock.get(l.componentId) ?? 0)})`)
      .join(", ")}${short.length > 3 ? "…" : ""}.`;
  }

  // Claim the order so a double click can't consume the components twice.
  const [claimed] = await db
    .update(schema.productionOrders)
    .set({ status: "completed", completedAt: new Date() })
    .where(and(eq(schema.productionOrders.id, id), eq(schema.productionOrders.status, "released")))
    .returning({ id: schema.productionOrders.id });
  if (!claimed) return "This order is already completed.";

  let received = false;
  try {
    const date = opts.date ?? todayYmd();
    const consumed = lines.map((l) => ({ quantity: l.requiredQty, unitCost: compById.get(l.componentId)!.costPrice }));
    const cost = productionCost(consumed, order.quantity, bom.labourCostPerUnit, bom.overheadCostPerUnit);
    const batchNo = finished.trackingMode === "batch" ? opts.batchNo?.trim() || order.number : null;

    // Receive the finished good first: tracking validation (batch dates, serial uniqueness) fails before components are touched.
    await moveStock(ctx, {
      productId: finished.id,
      warehouseId: order.warehouseId,
      quantity: order.quantity,
      type: "production_in",
      unitCost: cost.perUnit,
      reference: order.number,
      sourceType: "production_order",
      sourceId: id,
      note: `Produced from ${bom.name}`,
      post: false,
      tracking:
        finished.trackingMode === "batch"
          ? [{ batchNo: batchNo!, mfgDate: opts.mfgDate || date, expiryDate: opts.expiryDate || null }]
          : finished.trackingMode === "serial" && opts.serials?.length
            ? [{ serials: opts.serials }]
            : undefined,
    });
    received = true;

    for (const l of lines) {
      const p = compById.get(l.componentId)!;
      if (p.trackStock) {
        await moveStock(ctx, {
          productId: p.id,
          warehouseId: order.warehouseId,
          quantity: -l.requiredQty,
          type: "production_out",
          reference: order.number,
          sourceType: "production_order",
          sourceId: id,
          note: `Consumed for ${finished.sku} × ${order.quantity}`,
          post: false,
        });
      }
      await db
        .update(schema.productionOrderLines)
        .set({ consumedQty: l.requiredQty, unitCost: p.costPrice, cost: Math.round(l.requiredQty * p.costPrice) })
        .where(eq(schema.productionOrderLines.id, l.id));
    }

    const absorbed = cost.labour + cost.overhead;
    if (absorbed > 0) {
      await postJournal(ctx, {
        date,
        memo: `Manufacturing overhead absorbed — ${order.number}`,
        sourceType: "stock",
        sourceId: id,
        lines: [
          { key: "inventory", debit: absorbed },
          { accountId: await overheadAccountId(ctx.orgId), credit: absorbed },
        ],
      });
    }

    await db
      .update(schema.productionOrders)
      .set({
        materialCost: cost.material,
        labourCost: cost.labour,
        overheadCost: cost.overhead,
        totalCost: cost.total,
        unitCost: cost.perUnit,
        batchNo,
      })
      .where(eq(schema.productionOrders.id, id));
    await logActivity(ctx, {
      module: "inventory",
      entityType: "production_order",
      entityId: id,
      action: "completed",
      summary: `Completed ${order.number}: ${order.quantity} × ${finished.name}`,
    });
    return null;
  } catch (e) {
    // Nothing was written yet when the finished-good receipt is rejected, so the order can simply be retried.
    if (!received) {
      await db
        .update(schema.productionOrders)
        .set({ status: "released", completedAt: null })
        .where(and(eq(schema.productionOrders.id, id), eq(schema.productionOrders.status, "completed")));
    }
    return e instanceof Error ? e.message : "Couldn't complete the production order.";
  }
}

/* ───────────── Reads for pages ───────────── */

export async function listProductionOrders(orgId: number, opts: { productId?: number; limit?: number } = {}) {
  const conds = [eq(schema.productionOrders.orgId, orgId)];
  if (opts.productId) conds.push(eq(schema.productionOrders.productId, opts.productId));
  return db
    .select({
      order: schema.productionOrders,
      product: schema.products.name,
      sku: schema.products.sku,
      unit: schema.products.unit,
      warehouse: schema.warehouses.name,
      bom: schema.boms.name,
    })
    .from(schema.productionOrders)
    .innerJoin(schema.products, eq(schema.productionOrders.productId, schema.products.id))
    .innerJoin(schema.warehouses, eq(schema.productionOrders.warehouseId, schema.warehouses.id))
    .innerJoin(schema.boms, eq(schema.productionOrders.bomId, schema.boms.id))
    .where(and(...conds))
    .orderBy(desc(schema.productionOrders.id))
    .limit(opts.limit ?? 200);
}
