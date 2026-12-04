import "server-only";
import { and, asc, desc, eq, gt, inArray, lte, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Ctx } from "./activity";
import { addDaysYmd } from "./format";
import {
  allocateFefo,
  allocateSerialsFifo,
  applyManualPicks,
  autoBatchNo,
  parseSerialList,
  serialListError,
  type BatchLot,
} from "./inventory-batches";

/** Quantity of one batch or one serial unit touched by a movement (signed in the allocation table). */
export type Alloc = { batchId?: number; serialId?: number; quantity: number };

/** New batch / serial details for incoming stock. */
export type TrackingIn = {
  batchNo?: string;
  mfgDate?: string | null;
  expiryDate?: string | null;
  quantity?: number;
  serials?: string[];
};

export type TrackedProduct = {
  id: number;
  sku: string;
  trackingMode: (typeof schema.TRACKING_MODES)[number];
  costPrice: number;
  shelfLifeDays: number | null;
};

type IncomingOp =
  | {
      kind: "batch";
      batchNo: string;
      mfgDate: string | null;
      expiryDate: string | null;
      quantity: number;
    }
  | { kind: "serial"; serialNo: string }
  | { kind: "existing-batch"; batchId: number; quantity: number }
  | { kind: "existing-serial"; serialId: number };

const ts = (d: Date) => d.getTime();

/* ───────────── Outgoing: FEFO / oldest-first allocation ───────────── */

export async function loadLots(orgId: number, productId: number, warehouseId: number): Promise<BatchLot[]> {
  const rows = await db
    .select({
      batchId: schema.batchStock.batchId,
      batchNo: schema.stockBatches.batchNo,
      expiryDate: schema.stockBatches.expiryDate,
      receivedAt: schema.stockBatches.receivedAt,
      quantity: schema.batchStock.quantity,
    })
    .from(schema.batchStock)
    .innerJoin(schema.stockBatches, eq(schema.batchStock.batchId, schema.stockBatches.id))
    .where(
      and(
        eq(schema.batchStock.orgId, orgId),
        eq(schema.batchStock.productId, productId),
        eq(schema.batchStock.warehouseId, warehouseId),
        gt(schema.batchStock.quantity, 0),
      ),
    );
  return rows.map((r) => ({ ...r, receivedAt: ts(r.receivedAt) }));
}

async function loadSerials(orgId: number, productId: number, warehouseId: number) {
  const rows = await db
    .select({
      serialId: schema.stockSerials.id,
      serialNo: schema.stockSerials.serialNo,
      receivedAt: schema.stockSerials.receivedAt,
    })
    .from(schema.stockSerials)
    .where(
      and(
        eq(schema.stockSerials.orgId, orgId),
        eq(schema.stockSerials.productId, productId),
        eq(schema.stockSerials.status, "in_stock"),
        eq(schema.stockSerials.warehouseId, warehouseId),
      ),
    );
  return rows.map((r) => ({ ...r, receivedAt: ts(r.receivedAt) }));
}

/**
 * Decide which batches / serials leave a warehouse. Manual `picks` must cover the quantity exactly;
 * otherwise batches go first-expiry-first-out and serials oldest-received-first. Anything the tracked
 * stock cannot cover is returned as `shortfall` (stock may still go negative, like untracked products).
 */
export async function allocateOutgoing(
  orgId: number,
  product: TrackedProduct,
  warehouseId: number,
  need: number,
  opts: { picks?: Alloc[]; today: string; preferNonExpired?: boolean },
): Promise<{ allocations: Alloc[]; shortfall: number }> {
  if (product.trackingMode === "batch") {
    const lots = await loadLots(orgId, product.id, warehouseId);
    const picks = (opts.picks ?? []).filter((p) => p.batchId);
    if (picks.length) {
      const r = applyManualPicks(
        lots,
        picks.map((p) => ({ batchId: p.batchId!, quantity: p.quantity })),
        need,
      );
      if (r.error) throw new Error(r.error);
      return { allocations: r.allocations, shortfall: 0 };
    }
    if (!opts.preferNonExpired) return allocateFefo(lots, need);
    // Sales skip expired lots, falling back to them only when nothing else is left.
    const first = allocateFefo(lots, need, {
      today: opts.today,
      skipExpired: true,
    });
    if (!first.shortfall) return first;
    const used = new Map(first.allocations.map((a) => [a.batchId, a.quantity]));
    const rest = allocateFefo(
      lots.map((l) => ({
        ...l,
        quantity: l.quantity - (used.get(l.batchId) ?? 0),
      })),
      first.shortfall,
    );
    return {
      allocations: [...first.allocations, ...rest.allocations],
      shortfall: rest.shortfall,
    };
  }

  if (!Number.isInteger(need)) throw new Error("Serial-tracked products move in whole units.");
  const units = await loadSerials(orgId, product.id, warehouseId);
  const picks = (opts.picks ?? []).filter((p) => p.serialId);
  if (picks.length) {
    const byId = new Map(units.map((u) => [u.serialId, u]));
    const ids = new Set<number>();
    for (const p of picks) {
      if (!byId.has(p.serialId!)) throw new Error("A selected serial number is not in stock in this warehouse.");
      ids.add(p.serialId!);
    }
    if (ids.size !== need) throw new Error(`Select exactly ${need} serial number${need === 1 ? "" : "s"} (got ${ids.size}).`);
    return {
      allocations: [...ids].map((serialId) => ({ serialId, quantity: 1 })),
      shortfall: 0,
    };
  }
  const r = allocateSerialsFifo(units, need);
  return {
    allocations: r.picked.map((u) => ({ serialId: u.serialId, quantity: 1 })),
    shortfall: r.shortfall,
  };
}

async function applyOutgoing(ctx: Ctx, product: TrackedProduct, warehouseId: number, movementId: number, allocs: Alloc[]) {
  for (const a of allocs) {
    if (a.batchId) {
      await db
        .update(schema.batchStock)
        .set({ quantity: sql`${schema.batchStock.quantity} - ${a.quantity}` })
        .where(and(eq(schema.batchStock.batchId, a.batchId), eq(schema.batchStock.warehouseId, warehouseId)));
      await db.insert(schema.stockAllocations).values({
        orgId: ctx.orgId,
        movementId,
        productId: product.id,
        warehouseId,
        batchId: a.batchId,
        quantity: -a.quantity,
      });
    } else if (a.serialId) {
      await db.update(schema.stockSerials).set({ status: "out", warehouseId: null }).where(eq(schema.stockSerials.id, a.serialId));
      await db.insert(schema.stockAllocations).values({
        orgId: ctx.orgId,
        movementId,
        productId: product.id,
        warehouseId,
        serialId: a.serialId,
        quantity: -1,
      });
    }
  }
}

/* ───────────── Incoming: new / existing batches and serials ───────────── */

async function existingSerialNos(orgId: number, productId: number, serials: string[]) {
  if (!serials.length) return new Set<string>();
  const rows = await db
    .select({ serialNo: schema.stockSerials.serialNo })
    .from(schema.stockSerials)
    .where(and(eq(schema.stockSerials.orgId, orgId), eq(schema.stockSerials.productId, productId), inArray(schema.stockSerials.serialNo, serials)));
  return new Set(rows.map((r) => r.serialNo));
}

/** Receiving details saved on the PO line (set on the PO page before receiving). */
async function poLineTracking(orgId: number, product: TrackedProduct, poId: number, quantity: number): Promise<TrackingIn[] | null> {
  const lines = await db
    .select()
    .from(schema.purchaseOrderLines)
    .where(
      and(eq(schema.purchaseOrderLines.orgId, orgId), eq(schema.purchaseOrderLines.poId, poId), eq(schema.purchaseOrderLines.productId, product.id)),
    )
    .orderBy(asc(schema.purchaseOrderLines.id));
  for (const l of lines) {
    if (Math.abs(l.quantity - quantity) > 1e-9) continue;
    if (product.trackingMode === "batch" && l.batchNo) {
      const [used] = await db
        .select({ id: schema.stockBatches.id })
        .from(schema.stockBatches)
        .where(
          and(
            eq(schema.stockBatches.orgId, orgId),
            eq(schema.stockBatches.productId, product.id),
            eq(schema.stockBatches.batchNo, l.batchNo),
            eq(schema.stockBatches.sourceType, "purchase_order"),
            eq(schema.stockBatches.sourceId, poId),
          ),
        )
        .limit(1);
      if (!used)
        return [
          {
            batchNo: l.batchNo,
            mfgDate: l.mfgDate,
            expiryDate: l.expiryDate,
            quantity,
          },
        ];
    }
    if (product.trackingMode === "serial") {
      const serials = parseSerialList(l.serials);
      if (serials.length === quantity && !(await existingSerialNos(orgId, product.id, serials.slice(0, 1))).size) return [{ serials }];
    }
  }
  return null;
}

/** Units of this product previously sold from `warehouseId`, newest first — used to take returns back into the same batch/serial. */
async function returnTargets(
  orgId: number,
  product: TrackedProduct,
  m: {
    warehouseId: number;
    quantity: number;
    sourceType?: string | null;
    sourceId?: number | null;
  },
): Promise<Alloc[]> {
  const conds = [
    eq(schema.stockAllocations.orgId, orgId),
    eq(schema.stockAllocations.productId, product.id),
    eq(schema.stockMovements.type, "sale"),
    eq(schema.stockMovements.orgId, orgId),
  ];
  if (m.sourceType === "invoice_void" && m.sourceId)
    conds.push(eq(schema.stockMovements.sourceType, "invoice"), eq(schema.stockMovements.sourceId, m.sourceId));
  else conds.push(eq(schema.stockMovements.warehouseId, m.warehouseId));
  const sold = await db
    .select({
      batchId: schema.stockAllocations.batchId,
      serialId: schema.stockAllocations.serialId,
      quantity: schema.stockAllocations.quantity,
      status: schema.stockSerials.status,
    })
    .from(schema.stockAllocations)
    .innerJoin(schema.stockMovements, eq(schema.stockAllocations.movementId, schema.stockMovements.id))
    .leftJoin(schema.stockSerials, eq(schema.stockAllocations.serialId, schema.stockSerials.id))
    .where(and(...conds))
    .orderBy(desc(schema.stockAllocations.id))
    .limit(500);
  const out: Alloc[] = [];
  let left = m.quantity;
  for (const s of sold) {
    if (left <= 1e-9) break;
    if (s.serialId) {
      if (s.status !== "out") continue;
      out.push({ serialId: s.serialId, quantity: 1 });
      left -= 1;
    } else if (s.batchId) {
      const take = Math.min(-s.quantity, left);
      const prev = out.find((o) => o.batchId === s.batchId);
      if (prev) prev.quantity += take;
      else out.push({ batchId: s.batchId, quantity: take });
      left -= take;
    }
  }
  return out;
}

/** Turn a movement into the batch/serial rows it will create or restore. Validates before anything is written. */
async function planIncoming(
  ctx: Ctx,
  product: TrackedProduct,
  m: {
    warehouseId: number;
    quantity: number;
    type: string;
    reference?: string | null;
    sourceType?: string | null;
    sourceId?: number | null;
    tracking?: TrackingIn[];
    allocations?: Alloc[];
  },
  today: string,
): Promise<IncomingOp[]> {
  if (m.allocations) {
    return m.allocations.flatMap((a): IncomingOp[] =>
      a.batchId
        ? [{ kind: "existing-batch", batchId: a.batchId, quantity: a.quantity }]
        : a.serialId
          ? [{ kind: "existing-serial", serialId: a.serialId }]
          : [],
    );
  }

  let tracking = m.tracking;
  if (!tracking?.length && m.sourceType === "purchase_order" && m.sourceId)
    tracking = (await poLineTracking(ctx.orgId, product, m.sourceId, m.quantity)) ?? undefined;

  if (!tracking?.length && m.type === "sale_return") {
    const back = await returnTargets(ctx.orgId, product, m);
    const covered = back.reduce((s, a) => s + a.quantity, 0);
    if (Math.abs(covered - m.quantity) < 1e-9) {
      return back.map((a): IncomingOp =>
        a.batchId ? { kind: "existing-batch", batchId: a.batchId, quantity: a.quantity } : { kind: "existing-serial", serialId: a.serialId! },
      );
    }
  }

  if (product.trackingMode === "batch") {
    const specs = tracking?.length ? tracking : [{}];
    const total = specs.reduce((s, t) => s + (t.quantity ?? (specs.length === 1 ? m.quantity : 0)), 0);
    if (Math.abs(total - m.quantity) > 1e-9) throw new Error(`Batch quantities add up to ${total} but ${m.quantity} is being received.`);
    return specs.map((t): IncomingOp => {
      const batchNo = (t.batchNo ?? "").trim() || autoBatchNo(m.type, m.reference, today);
      if (batchNo.length > 60) throw new Error("Batch number is too long.");
      const mfgDate = t.mfgDate || null;
      let expiryDate = t.expiryDate || null;
      if (mfgDate && expiryDate && expiryDate < mfgDate) throw new Error(`Batch ${batchNo}: expiry is before manufacturing date.`);
      if (!expiryDate && product.shelfLifeDays) expiryDate = addDaysYmd(mfgDate ?? today, product.shelfLifeDays);
      return {
        kind: "batch",
        batchNo,
        mfgDate,
        expiryDate,
        quantity: t.quantity ?? m.quantity,
      };
    });
  }

  // Serial-tracked
  if (!Number.isInteger(m.quantity)) throw new Error("Serial-tracked products move in whole units.");
  let serials = (tracking ?? []).flatMap((t) => t.serials ?? []);
  if (!serials.length) {
    const stamp = Date.now().toString(36).toUpperCase();
    serials = Array.from({ length: m.quantity }, (_, i) => `${product.sku}-${stamp}-${String(i + 1).padStart(3, "0")}`);
  }
  const problem = serialListError(serials, m.quantity);
  if (problem) throw new Error(problem);
  const clash = await existingSerialNos(ctx.orgId, product.id, serials);
  if (clash.size) throw new Error(`Serial ${[...clash].slice(0, 3).join(", ")} already exists for ${product.sku}.`);
  return serials.map((serialNo) => ({ kind: "serial", serialNo }));
}

async function applyIncoming(
  ctx: Ctx,
  product: TrackedProduct,
  warehouseId: number,
  movementId: number,
  ops: IncomingOp[],
  unitCost: number,
  source: { type: string | null; id: number | null },
): Promise<Alloc[]> {
  const out: Alloc[] = [];
  const addToBatch = async (batchId: number, quantity: number) => {
    await db
      .insert(schema.batchStock)
      .values({
        orgId: ctx.orgId,
        batchId,
        productId: product.id,
        warehouseId,
        quantity,
      })
      .onConflictDoUpdate({
        target: [schema.batchStock.batchId, schema.batchStock.warehouseId],
        set: { quantity: sql`${schema.batchStock.quantity} + ${quantity}` },
      });
    await db.insert(schema.stockAllocations).values({
      orgId: ctx.orgId,
      movementId,
      productId: product.id,
      warehouseId,
      batchId,
      quantity,
    });
    out.push({ batchId, quantity });
  };

  for (const op of ops) {
    if (op.kind === "batch") {
      const [found] = await db
        .select()
        .from(schema.stockBatches)
        .where(
          and(eq(schema.stockBatches.orgId, ctx.orgId), eq(schema.stockBatches.productId, product.id), eq(schema.stockBatches.batchNo, op.batchNo)),
        )
        .limit(1);
      let batchId = found?.id;
      if (found) {
        const patch: Partial<typeof schema.stockBatches.$inferInsert> = {};
        if (!found.mfgDate && op.mfgDate) patch.mfgDate = op.mfgDate;
        if (!found.expiryDate && op.expiryDate) patch.expiryDate = op.expiryDate;
        if (Object.keys(patch).length) await db.update(schema.stockBatches).set(patch).where(eq(schema.stockBatches.id, found.id));
      } else {
        const [created] = await db
          .insert(schema.stockBatches)
          .values({
            orgId: ctx.orgId,
            productId: product.id,
            batchNo: op.batchNo,
            mfgDate: op.mfgDate,
            expiryDate: op.expiryDate,
            unitCost,
            sourceType: source.type,
            sourceId: source.id,
          })
          .returning({ id: schema.stockBatches.id });
        batchId = created.id;
      }
      await addToBatch(batchId!, op.quantity);
    } else if (op.kind === "existing-batch") {
      const [b] = await db
        .select({ id: schema.stockBatches.id })
        .from(schema.stockBatches)
        .where(and(eq(schema.stockBatches.id, op.batchId), eq(schema.stockBatches.orgId, ctx.orgId), eq(schema.stockBatches.productId, product.id)))
        .limit(1);
      if (!b) throw new Error("Batch not found.");
      await addToBatch(b.id, op.quantity);
    } else if (op.kind === "serial") {
      const [created] = await db
        .insert(schema.stockSerials)
        .values({
          orgId: ctx.orgId,
          productId: product.id,
          serialNo: op.serialNo,
          status: "in_stock",
          warehouseId,
          unitCost,
          sourceType: source.type,
          sourceId: source.id,
        })
        .returning({ id: schema.stockSerials.id });
      await db.insert(schema.stockAllocations).values({
        orgId: ctx.orgId,
        movementId,
        productId: product.id,
        warehouseId,
        serialId: created.id,
        quantity: 1,
      });
      out.push({ serialId: created.id, quantity: 1 });
    } else {
      const [s] = await db
        .select({ id: schema.stockSerials.id })
        .from(schema.stockSerials)
        .where(and(eq(schema.stockSerials.id, op.serialId), eq(schema.stockSerials.orgId, ctx.orgId), eq(schema.stockSerials.productId, product.id)))
        .limit(1);
      if (!s) throw new Error("Serial number not found.");
      await db.update(schema.stockSerials).set({ status: "in_stock", warehouseId }).where(eq(schema.stockSerials.id, s.id));
      await db.insert(schema.stockAllocations).values({
        orgId: ctx.orgId,
        movementId,
        productId: product.id,
        warehouseId,
        serialId: s.id,
        quantity: 1,
      });
      out.push({ serialId: s.id, quantity: 1 });
    }
  }
  return out;
}

export type TrackedMove = {
  warehouseId: number;
  quantity: number;
  type: string;
  reference?: string | null;
  sourceType?: string | null;
  sourceId?: number | null;
  unitCost: number;
  tracking?: TrackingIn[];
  allocations?: Alloc[];
  today: string;
};

/** Phase 1 (before any write): validate and decide the allocations. Throws on invalid input. */
export async function planTrackedMove(ctx: Ctx, product: TrackedProduct, m: TrackedMove) {
  if (m.quantity < 0) {
    const plan = await allocateOutgoing(ctx.orgId, product, m.warehouseId, -m.quantity, {
      picks: m.allocations,
      today: m.today,
      preferNonExpired: m.type === "sale",
    });
    return {
      outgoing: plan.allocations,
      incoming: [] as IncomingOp[],
      unallocated: plan.shortfall,
    };
  }
  return {
    outgoing: [] as Alloc[],
    incoming: await planIncoming(ctx, product, m, m.today),
    unallocated: 0,
  };
}

/** Phase 2 (after the movement row exists): write batch/serial rows and allocations; returns what was touched. */
export async function applyTrackedMove(
  ctx: Ctx,
  product: TrackedProduct,
  m: TrackedMove,
  movementId: number,
  plan: Awaited<ReturnType<typeof planTrackedMove>>,
): Promise<Alloc[]> {
  if (m.quantity < 0) {
    await applyOutgoing(ctx, product, m.warehouseId, movementId, plan.outgoing);
    return plan.outgoing;
  }
  return applyIncoming(ctx, product, m.warehouseId, movementId, plan.incoming, m.unitCost, { type: m.sourceType ?? null, id: m.sourceId ?? null });
}

/* ───────────── Switching a product to tracked ───────────── */

/**
 * Bring stock that existed before tracking was switched on under tracking: one "LEGACY" batch per warehouse
 * level, or one generated serial per unit. No movement is recorded — physical stock is unchanged.
 */
export async function adoptExistingStock(ctx: Ctx, product: TrackedProduct) {
  if (product.trackingMode === "none") return 0;
  const [hasBatch] = await db
    .select({ id: schema.batchStock.id })
    .from(schema.batchStock)
    .where(and(eq(schema.batchStock.orgId, ctx.orgId), eq(schema.batchStock.productId, product.id)))
    .limit(1);
  const [hasSerial] = await db
    .select({ id: schema.stockSerials.id })
    .from(schema.stockSerials)
    .where(and(eq(schema.stockSerials.orgId, ctx.orgId), eq(schema.stockSerials.productId, product.id)))
    .limit(1);
  if (hasBatch || hasSerial) return 0;
  const levels = await db
    .select()
    .from(schema.stockLevels)
    .where(and(eq(schema.stockLevels.orgId, ctx.orgId), eq(schema.stockLevels.productId, product.id), gt(schema.stockLevels.quantity, 0)));
  if (!levels.length) return 0;
  let adopted = 0;

  if (product.trackingMode === "batch") {
    const [batch] = await db
      .insert(schema.stockBatches)
      .values({
        orgId: ctx.orgId,
        productId: product.id,
        batchNo: "LEGACY",
        unitCost: product.costPrice,
        sourceType: "adopt",
      })
      .onConflictDoNothing()
      .returning({ id: schema.stockBatches.id });
    const batchId =
      batch?.id ??
      (
        await db
          .select({ id: schema.stockBatches.id })
          .from(schema.stockBatches)
          .where(
            and(eq(schema.stockBatches.orgId, ctx.orgId), eq(schema.stockBatches.productId, product.id), eq(schema.stockBatches.batchNo, "LEGACY")),
          )
          .limit(1)
      )[0].id;
    for (const l of levels) {
      await db
        .insert(schema.batchStock)
        .values({
          orgId: ctx.orgId,
          batchId,
          productId: product.id,
          warehouseId: l.warehouseId,
          quantity: l.quantity,
        })
        .onConflictDoNothing();
      adopted += l.quantity;
    }
    return adopted;
  }

  let n = 0;
  for (const l of levels) {
    for (let i = 0; i < Math.floor(l.quantity); i++) {
      n++;
      await db
        .insert(schema.stockSerials)
        .values({
          orgId: ctx.orgId,
          productId: product.id,
          serialNo: `${product.sku}-L${String(n).padStart(4, "0")}`,
          status: "in_stock",
          warehouseId: l.warehouseId,
          unitCost: product.costPrice,
          sourceType: "adopt",
        })
        .onConflictDoNothing();
      adopted++;
    }
  }
  return adopted;
}

/* ───────────── Reads for pages ───────────── */

/** Batches with stock for one product, with the quantity in each warehouse. */
export async function productBatches(orgId: number, productId: number) {
  const rows = await db
    .select({
      batchId: schema.stockBatches.id,
      batchNo: schema.stockBatches.batchNo,
      mfgDate: schema.stockBatches.mfgDate,
      expiryDate: schema.stockBatches.expiryDate,
      unitCost: schema.stockBatches.unitCost,
      receivedAt: schema.stockBatches.receivedAt,
      warehouseId: schema.batchStock.warehouseId,
      quantity: schema.batchStock.quantity,
    })
    .from(schema.stockBatches)
    .leftJoin(schema.batchStock, eq(schema.batchStock.batchId, schema.stockBatches.id))
    .where(and(eq(schema.stockBatches.orgId, orgId), eq(schema.stockBatches.productId, productId)))
    .orderBy(asc(schema.stockBatches.expiryDate), asc(schema.stockBatches.id));
  const map = new Map<
    number,
    {
      batchId: number;
      batchNo: string;
      mfgDate: string | null;
      expiryDate: string | null;
      unitCost: number;
      receivedAt: Date;
      total: number;
      byWarehouse: Map<number, number>;
    }
  >();
  for (const r of rows) {
    const b = map.get(r.batchId) ?? {
      batchId: r.batchId,
      batchNo: r.batchNo,
      mfgDate: r.mfgDate,
      expiryDate: r.expiryDate,
      unitCost: r.unitCost,
      receivedAt: r.receivedAt,
      total: 0,
      byWarehouse: new Map(),
    };
    if (r.warehouseId !== null && r.quantity) {
      b.total += r.quantity;
      b.byWarehouse.set(r.warehouseId, (b.byWarehouse.get(r.warehouseId) ?? 0) + r.quantity);
    }
    map.set(r.batchId, b);
  }
  return [...map.values()];
}

export async function productSerials(orgId: number, productId: number, limit = 200) {
  return db
    .select({
      id: schema.stockSerials.id,
      serialNo: schema.stockSerials.serialNo,
      status: schema.stockSerials.status,
      warehouseId: schema.stockSerials.warehouseId,
      receivedAt: schema.stockSerials.receivedAt,
    })
    .from(schema.stockSerials)
    .where(and(eq(schema.stockSerials.orgId, orgId), eq(schema.stockSerials.productId, productId)))
    .orderBy(asc(schema.stockSerials.status), asc(schema.stockSerials.serialNo))
    .limit(limit);
}

/** Batches with stock that expire within `withinDays` (or already have), soonest first. */
export async function expiryReport(orgId: number, today: string, withinDays: number) {
  const rows = await db
    .select({
      batchId: schema.stockBatches.id,
      productId: schema.stockBatches.productId,
      batchNo: schema.stockBatches.batchNo,
      expiryDate: schema.stockBatches.expiryDate,
      product: schema.products.name,
      sku: schema.products.sku,
      unit: schema.products.unit,
      costPrice: schema.products.costPrice,
      quantity: sql<number>`coalesce(sum(${schema.batchStock.quantity}), 0)`,
    })
    .from(schema.stockBatches)
    .innerJoin(schema.batchStock, eq(schema.batchStock.batchId, schema.stockBatches.id))
    .innerJoin(schema.products, eq(schema.stockBatches.productId, schema.products.id))
    .where(and(eq(schema.stockBatches.orgId, orgId), lte(schema.stockBatches.expiryDate, addDaysYmd(today, withinDays))))
    .groupBy(schema.stockBatches.id)
    .having(sql`sum(${schema.batchStock.quantity}) > 0`)
    .orderBy(asc(schema.stockBatches.expiryDate));
  return rows.map((r) => ({
    ...r,
    quantity: Number(r.quantity),
    expiryDate: r.expiryDate as string,
  }));
}

/** Every batch with stock or history across the workspace (for the traceability list). */
export async function listBatches(orgId: number, opts: { q?: string; productId?: number } = {}) {
  const conds = [eq(schema.stockBatches.orgId, orgId)];
  if (opts.productId) conds.push(eq(schema.stockBatches.productId, opts.productId));
  const rows = await db
    .select({
      batchId: schema.stockBatches.id,
      productId: schema.stockBatches.productId,
      batchNo: schema.stockBatches.batchNo,
      mfgDate: schema.stockBatches.mfgDate,
      expiryDate: schema.stockBatches.expiryDate,
      product: schema.products.name,
      sku: schema.products.sku,
      quantity: sql<number>`coalesce(sum(${schema.batchStock.quantity}), 0)`,
    })
    .from(schema.stockBatches)
    .innerJoin(schema.products, eq(schema.stockBatches.productId, schema.products.id))
    .leftJoin(schema.batchStock, eq(schema.batchStock.batchId, schema.stockBatches.id))
    .where(and(...conds))
    .groupBy(schema.stockBatches.id)
    .orderBy(asc(schema.stockBatches.expiryDate), desc(schema.stockBatches.id))
    .limit(500);
  const q = (opts.q ?? "").trim().toLowerCase();
  return rows
    .map((r) => ({ ...r, quantity: Number(r.quantity) }))
    .filter((r) => !q || r.batchNo.toLowerCase().includes(q) || r.product.toLowerCase().includes(q) || r.sku.toLowerCase().includes(q));
}

/** Where a batch came from and everywhere it went. */
export async function batchTrace(orgId: number, batchId: number) {
  const [batch] = await db
    .select({
      batch: schema.stockBatches,
      product: schema.products.name,
      sku: schema.products.sku,
      unit: schema.products.unit,
      barcode: schema.products.barcode,
      sellingPrice: schema.products.sellingPrice,
    })
    .from(schema.stockBatches)
    .innerJoin(schema.products, eq(schema.stockBatches.productId, schema.products.id))
    .where(and(eq(schema.stockBatches.id, batchId), eq(schema.stockBatches.orgId, orgId)))
    .limit(1);
  if (!batch) return null;
  const [levels, history] = await Promise.all([
    db
      .select({
        warehouse: schema.warehouses.name,
        quantity: schema.batchStock.quantity,
      })
      .from(schema.batchStock)
      .innerJoin(schema.warehouses, eq(schema.batchStock.warehouseId, schema.warehouses.id))
      .where(and(eq(schema.batchStock.batchId, batchId), eq(schema.batchStock.orgId, orgId))),
    traceRows(orgId, eq(schema.stockAllocations.batchId, batchId)),
  ]);
  return { ...batch, levels: levels.filter((l) => l.quantity !== 0), history };
}

export async function serialTrace(orgId: number, serialId: number) {
  const [serial] = await db
    .select({
      serial: schema.stockSerials,
      product: schema.products.name,
      sku: schema.products.sku,
      warehouse: schema.warehouses.name,
    })
    .from(schema.stockSerials)
    .innerJoin(schema.products, eq(schema.stockSerials.productId, schema.products.id))
    .leftJoin(schema.warehouses, eq(schema.stockSerials.warehouseId, schema.warehouses.id))
    .where(and(eq(schema.stockSerials.id, serialId), eq(schema.stockSerials.orgId, orgId)))
    .limit(1);
  if (!serial) return null;
  return {
    ...serial,
    history: await traceRows(orgId, eq(schema.stockAllocations.serialId, serialId)),
  };
}

function traceRows(orgId: number, where: ReturnType<typeof eq>) {
  return db
    .select({
      id: schema.stockAllocations.id,
      createdAt: schema.stockMovements.createdAt,
      type: schema.stockMovements.type,
      quantity: schema.stockAllocations.quantity,
      reference: schema.stockMovements.reference,
      note: schema.stockMovements.note,
      sourceType: schema.stockMovements.sourceType,
      sourceId: schema.stockMovements.sourceId,
      warehouse: schema.warehouses.name,
    })
    .from(schema.stockAllocations)
    .innerJoin(schema.stockMovements, eq(schema.stockAllocations.movementId, schema.stockMovements.id))
    .innerJoin(schema.warehouses, eq(schema.stockAllocations.warehouseId, schema.warehouses.id))
    .where(and(eq(schema.stockAllocations.orgId, orgId), where))
    .orderBy(asc(schema.stockAllocations.id));
}

/** Compact "batch · serial" labels per movement id, for the movement tables. */
export async function movementLots(orgId: number, movementIds: number[]) {
  const out = new Map<number, string>();
  if (!movementIds.length) return out;
  const rows = await db
    .select({
      movementId: schema.stockAllocations.movementId,
      batchNo: schema.stockBatches.batchNo,
      serialNo: schema.stockSerials.serialNo,
      quantity: schema.stockAllocations.quantity,
    })
    .from(schema.stockAllocations)
    .leftJoin(schema.stockBatches, eq(schema.stockAllocations.batchId, schema.stockBatches.id))
    .leftJoin(schema.stockSerials, eq(schema.stockAllocations.serialId, schema.stockSerials.id))
    .where(and(eq(schema.stockAllocations.orgId, orgId), inArray(schema.stockAllocations.movementId, movementIds)));
  const parts = new Map<number, string[]>();
  for (const r of rows) {
    const label = r.batchNo ? `${r.batchNo} ×${Math.abs(r.quantity)}` : r.serialNo ? `S/N ${r.serialNo}` : null;
    if (label) parts.set(r.movementId, [...(parts.get(r.movementId) ?? []), label]);
  }
  for (const [id, list] of parts) out.set(id, list.length > 3 ? `${list.slice(0, 3).join(", ")} +${list.length - 3} more` : list.join(", "));
  return out;
}
