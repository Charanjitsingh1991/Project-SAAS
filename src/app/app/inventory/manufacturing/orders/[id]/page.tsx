import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { and, desc, eq } from "drizzle-orm";
import { ActionButton, Input, SubmitButton, Textarea } from "@/components/app/forms";
import { Badge, Card, EmptyState, PageHeader, Stat, StatusBadge, Table, Td, Th } from "@/components/app/ui";
import { db, schema } from "@/db";
import { movementLots } from "@/lib/batches";
import { formatDate, formatMoney } from "@/lib/format";
import { fmtQty } from "@/lib/inventory";
import { availability } from "@/lib/inventory-bom";
import { checkAvailability } from "@/lib/manufacturing";
import { requireWorkspace } from "@/lib/tenancy";
import { cancelOrderAction, completeOrderAction, releaseOrderAction } from "../../../mfg-actions";
import { MovementTable } from "../../../_components/movement-table";
import { ErrorBanner } from "../../../_components/parts";
import { INVENTORY_TABS } from "../../../tabs";

export const metadata: Metadata = { title: "Production order" };

export default async function ProductionOrderPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; done?: string }> }) {
  const ws = await requireWorkspace({ module: "inventory" });
  const id = Number((await params).id);
  if (!Number.isInteger(id)) notFound();
  const sp = await searchParams;
  const orgId = ws.org.id;
  const cur = ws.org.currency;

  const [row] = await db
    .select({ order: schema.productionOrders, product: schema.products, warehouse: schema.warehouses.name, bom: schema.boms.name })
    .from(schema.productionOrders)
    .innerJoin(schema.products, eq(schema.productionOrders.productId, schema.products.id))
    .innerJoin(schema.warehouses, eq(schema.productionOrders.warehouseId, schema.warehouses.id))
    .innerJoin(schema.boms, eq(schema.productionOrders.bomId, schema.boms.id))
    .where(and(eq(schema.productionOrders.id, id), eq(schema.productionOrders.orgId, orgId)))
    .limit(1);
  if (!row) notFound();
  const { order, product, warehouse, bom } = row;

  const lines = await db
    .select({ line: schema.productionOrderLines, name: schema.products.name, sku: schema.products.sku, unit: schema.products.unit, onHand: schema.stockLevels.quantity })
    .from(schema.productionOrderLines)
    .innerJoin(schema.products, eq(schema.productionOrderLines.componentId, schema.products.id))
    .leftJoin(schema.stockLevels, and(eq(schema.stockLevels.productId, schema.productionOrderLines.componentId), eq(schema.stockLevels.warehouseId, order.warehouseId)))
    .where(and(eq(schema.productionOrderLines.orderId, id), eq(schema.productionOrderLines.orgId, orgId)))
    .orderBy(schema.productionOrderLines.id);
  const open = order.status === "draft" || order.status === "released";

  // Draft orders preview the current BOM; released orders use the requirements frozen at release.
  const avail = order.status === "draft" ? await checkAvailability(orgId, order.bomId, order.quantity, order.warehouseId) : null;
  const names = new Map(
    (await db.select({ id: schema.products.id, name: schema.products.name, sku: schema.products.sku, unit: schema.products.unit }).from(schema.products).where(eq(schema.products.orgId, orgId))).map((p) => [p.id, p]),
  );
  const releasedRows = order.status === "released" ? availability(lines.map((l) => ({ componentId: l.line.componentId, quantity: l.line.requiredQty })), (pid) => lines.find((l) => l.line.componentId === pid)?.onHand ?? 0) : null;
  const rows = avail?.direct ?? releasedRows;
  const short = rows?.filter((r) => r.shortage > 0) ?? [];

  const moves = await db
    .select({
      id: schema.stockMovements.id,
      createdAt: schema.stockMovements.createdAt,
      type: schema.stockMovements.type,
      quantity: schema.stockMovements.quantity,
      reference: schema.stockMovements.reference,
      note: schema.stockMovements.note,
      productId: schema.stockMovements.productId,
      product: schema.products.name,
      sku: schema.products.sku,
      warehouse: schema.warehouses.name,
    })
    .from(schema.stockMovements)
    .innerJoin(schema.products, eq(schema.stockMovements.productId, schema.products.id))
    .innerJoin(schema.warehouses, eq(schema.stockMovements.warehouseId, schema.warehouses.id))
    .where(and(eq(schema.stockMovements.orgId, orgId), eq(schema.stockMovements.sourceType, "production_order"), eq(schema.stockMovements.sourceId, id)))
    .orderBy(desc(schema.stockMovements.id));
  const lots = await movementLots(orgId, moves.map((m) => m.id));
  const [batch] = order.batchNo
    ? await db.select({ id: schema.stockBatches.id }).from(schema.stockBatches).where(and(eq(schema.stockBatches.orgId, orgId), eq(schema.stockBatches.productId, product.id), eq(schema.stockBatches.batchNo, order.batchNo))).limit(1)
    : [];

  return (
    <>
      <PageHeader
        title={order.number}
        description={
          <span className="inline-flex flex-wrap items-center gap-2">
            <StatusBadge value={order.status} /> {fmtQty(order.quantity)} × {product.name} · {bom} · {warehouse}
          </span>
        }
        tabs={INVENTORY_TABS("manufacturing")}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {order.status === "draft" && (
              <ActionButton action={releaseOrderAction} fields={{ id }} className="h-10 bg-ink px-5 text-paper hover:bg-ink/85">
                Release
              </ActionButton>
            )}
            {open && (
              <ActionButton action={cancelOrderAction} fields={{ id }} confirm={`Cancel ${order.number}?`} className="h-10 px-4">
                Cancel order
              </ActionButton>
            )}
            <Link href="/app/inventory/manufacturing" className="text-sm text-ink-soft hover:text-ink">
              ← Production
            </Link>
          </div>
        }
      />
      <ErrorBanner message={sp.error} />
      {sp.done && <p className="mb-5 rounded-xl bg-mint/60 px-4 py-2.5 text-sm">Production completed — components were consumed and the finished goods are in stock.</p>}

      {order.status === "completed" && (
        <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <Stat label="Material" value={formatMoney(order.materialCost, cur)} tone="sky" />
          <Stat label="Labour" value={formatMoney(order.labourCost, cur)} tone="butter" />
          <Stat label="Overhead" value={formatMoney(order.overheadCost, cur)} tone="lilac" />
          <Stat label="Total cost" value={formatMoney(order.totalCost, cur)} tone="card" />
          <Stat label="Unit cost" value={formatMoney(order.unitCost, cur)} hint={order.completedAt ? `Completed ${formatDate(order.completedAt)}` : undefined} tone="mint" />
        </div>
      )}

      {open && rows && (
        <Card title={order.status === "draft" ? "Availability (current BOM)" : "Component availability"} actions={short.length ? <Badge tone="rose">{short.length} short</Badge> : <Badge tone="mint">all available</Badge>}>
          <Table>
            <thead>
              <tr>
                <Th>Component</Th>
                <Th className="text-right">Required</Th>
                <Th className="text-right">In {warehouse}</Th>
                <Th className="text-right">Shortage</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const p = names.get(r.componentId);
                return (
                  <tr key={r.componentId}>
                    <Td>
                      <Link href={`/app/inventory/products/${r.componentId}`} className="font-medium hover:underline">
                        {p?.name}
                      </Link>
                      <span className="ml-2 font-mono text-xs text-ink-mute">{p?.sku}</span>
                      {r.manufactured && <Badge tone="lilac">manufactured</Badge>}
                    </Td>
                    <Td className="text-right tabular-nums">
                      {fmtQty(r.required)} {p?.unit}
                    </Td>
                    <Td className="text-right tabular-nums">{fmtQty(r.available)}</Td>
                    <Td className={`text-right tabular-nums ${r.shortage > 0 ? "font-medium text-signal" : "text-ink-mute"}`}>{r.shortage > 0 ? fmtQty(r.shortage) : "—"}</Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
          {avail && avail.raw.length > 0 && avail.tree.some((t) => t.manufactured) && (
            <div className="mt-5 border-t border-line pt-4">
              <p className="mb-2 text-sm font-medium">Raw materials if sub-assemblies are built too</p>
              <Table>
                <thead>
                  <tr>
                    <Th>Material</Th>
                    <Th className="text-right">Required</Th>
                    <Th className="text-right">Available</Th>
                    <Th className="text-right">Shortage</Th>
                  </tr>
                </thead>
                <tbody>
                  {avail.raw.map((r) => (
                    <tr key={r.componentId}>
                      <Td>{names.get(r.componentId)?.name}</Td>
                      <Td className="text-right tabular-nums">{fmtQty(r.required)}</Td>
                      <Td className="text-right tabular-nums">{fmtQty(r.available)}</Td>
                      <Td className={`text-right tabular-nums ${r.shortage > 0 ? "font-medium text-signal" : "text-ink-mute"}`}>{r.shortage > 0 ? fmtQty(r.shortage) : "—"}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          )}
        </Card>
      )}

      {order.status === "released" && (
        <Card title="Complete production" className="mt-6">
          <form action={completeOrderAction} className="space-y-4">
            <input type="hidden" name="id" value={id} />
            {product.trackingMode === "batch" && (
              <div className="grid gap-4 sm:grid-cols-3">
                <Input label="Batch number" name="batchNo" placeholder={`Auto (${order.number})`} />
                <Input label="Manufactured" name="mfgDate" type="date" />
                <Input label={product.shelfLifeDays ? `Expiry (default +${product.shelfLifeDays}d)` : "Expiry"} name="expiryDate" type="date" />
              </div>
            )}
            {product.trackingMode === "serial" && <Textarea label={`Serial numbers — one per line (${fmtQty(order.quantity)} needed; generated if blank)`} name="serials" rows={3} />}
            {short.length > 0 && <p className="rounded-xl bg-signal/10 px-3 py-2 text-sm text-signal">Not enough stock for {short.length} component{short.length === 1 ? "" : "s"} — completion will be refused until they are available.</p>}
            <p className="text-sm text-ink-soft">Consumes the components above (first-expiry-first-out for batches) and receives {fmtQty(order.quantity)} × {product.name} at the rolled-up cost, adding labour and overhead.</p>
            <SubmitButton>Complete production</SubmitButton>
          </form>
        </Card>
      )}

      {order.status === "completed" && (
        <Card title="Cost breakdown" className="mt-6" actions={batch ? <Link href={`/app/inventory/batches/${batch.id}`} className="text-sm text-ink-soft hover:text-ink">Batch {order.batchNo} →</Link> : undefined}>
          <Table>
            <thead>
              <tr>
                <Th>Component</Th>
                <Th className="text-right">Consumed</Th>
                <Th className="text-right">Unit cost</Th>
                <Th className="text-right">Cost</Th>
              </tr>
            </thead>
            <tbody>
              {lines.map(({ line, name, sku, unit }) => (
                <tr key={line.id}>
                  <Td>
                    {name} <span className="font-mono text-xs text-ink-mute">{sku}</span>
                  </Td>
                  <Td className="text-right tabular-nums">
                    {fmtQty(line.consumedQty)} {unit}
                  </Td>
                  <Td className="text-right tabular-nums">{formatMoney(line.unitCost, cur)}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(line.cost, cur)}</Td>
                </tr>
              ))}
              <tr className="border-t border-line">
                <Td className="text-ink-soft">Labour</Td>
                <Td />
                <Td />
                <Td className="text-right tabular-nums">{formatMoney(order.labourCost, cur)}</Td>
              </tr>
              <tr>
                <Td className="text-ink-soft">Overhead (absorbed)</Td>
                <Td />
                <Td />
                <Td className="text-right tabular-nums">{formatMoney(order.overheadCost, cur)}</Td>
              </tr>
              <tr className="font-semibold">
                <Td>Total</Td>
                <Td />
                <Td className="text-right tabular-nums">{formatMoney(order.unitCost, cur)} / unit</Td>
                <Td className="text-right tabular-nums">{formatMoney(order.totalCost, cur)}</Td>
              </tr>
            </tbody>
          </Table>
        </Card>
      )}

      <Card title="Stock movements" className="mt-6">
        {moves.length === 0 ? <EmptyState title="No movements yet">Completing the order consumes the components and receives the finished goods.</EmptyState> : <MovementTable rows={moves.map((m) => ({ ...m, lots: lots.get(m.id) }))} />}
      </Card>
    </>
  );
}
