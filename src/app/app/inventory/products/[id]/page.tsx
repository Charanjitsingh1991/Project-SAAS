import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { and, desc, eq } from "drizzle-orm";
import { Card, EmptyState, PageHeader, Stat, StatusBadge, Table, Td, Th } from "@/components/app/ui";
import { db, schema } from "@/db";
import { labelCode } from "@/lib/barcode";
import { movementLots, productBatches, productSerials } from "@/lib/batches";
import { formatDate, formatMoney, todayYmd } from "@/lib/format";
import { listProductionOrders } from "@/lib/manufacturing";
import { COVER_WINDOW_DAYS, daysOfCover, fmtQty, isLowStock, marginPct, withRunningBalance } from "@/lib/inventory";
import { getVendors, getWarehouses, stockStats } from "@/lib/inventory-data";
import { packFor, requireWorkspace } from "@/lib/tenancy";
import { BarcodeSvg } from "../../_components/barcode-svg";
import { MovementTable } from "../../_components/movement-table";
import { ExpiryBadge, Qty } from "../../_components/parts";
import { ProductForm } from "../../_components/product-form";
import { inventoryTax } from "../../_components/tax";
import { StockActionForms } from "../../_components/stock-forms";
import { INVENTORY_TABS } from "../../tabs";

export const metadata: Metadata = { title: "Product" };

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const ws = await requireWorkspace({ module: "inventory" });
  const id = Number((await params).id);
  if (!Number.isInteger(id)) notFound();
  const orgId = ws.org.id;
  const cur = ws.org.currency;
  const tax = inventoryTax(packFor(ws));

  const [product] = await db.select().from(schema.products).where(and(eq(schema.products.id, id), eq(schema.products.orgId, orgId))).limit(1);
  if (!product) notFound();

  const [warehouses, vendors, levels, moves, poLines, batches, serials, builds, boms] = await Promise.all([
    getWarehouses(orgId),
    getVendors(orgId),
    db.select().from(schema.stockLevels).where(and(eq(schema.stockLevels.productId, id), eq(schema.stockLevels.orgId, orgId))),
    db
      .select({
        id: schema.stockMovements.id,
        createdAt: schema.stockMovements.createdAt,
        type: schema.stockMovements.type,
        quantity: schema.stockMovements.quantity,
        reference: schema.stockMovements.reference,
        note: schema.stockMovements.note,
        productId: schema.stockMovements.productId,
        warehouse: schema.warehouses.name,
      })
      .from(schema.stockMovements)
      .innerJoin(schema.warehouses, eq(schema.stockMovements.warehouseId, schema.warehouses.id))
      .where(and(eq(schema.stockMovements.productId, id), eq(schema.stockMovements.orgId, orgId)))
      .orderBy(schema.stockMovements.id),
    db
      .select({
        poId: schema.purchaseOrders.id,
        number: schema.purchaseOrders.number,
        status: schema.purchaseOrders.status,
        orderDate: schema.purchaseOrders.orderDate,
        vendor: schema.vendors.name,
        quantity: schema.purchaseOrderLines.quantity,
        unitCost: schema.purchaseOrderLines.unitCost,
      })
      .from(schema.purchaseOrderLines)
      .innerJoin(schema.purchaseOrders, eq(schema.purchaseOrderLines.poId, schema.purchaseOrders.id))
      .innerJoin(schema.vendors, eq(schema.purchaseOrders.vendorId, schema.vendors.id))
      .where(and(eq(schema.purchaseOrderLines.productId, id), eq(schema.purchaseOrderLines.orgId, orgId)))
      .orderBy(desc(schema.purchaseOrders.id)),
    product.trackingMode === "batch" ? productBatches(orgId, id) : Promise.resolve([]),
    product.trackingMode === "serial" ? productSerials(orgId, id) : Promise.resolve([]),
    listProductionOrders(orgId, { productId: id, limit: 10 }),
    db.select({ id: schema.boms.id, name: schema.boms.name, active: schema.boms.active }).from(schema.boms).where(and(eq(schema.boms.productId, id), eq(schema.boms.orgId, orgId))),
  ]);
  const today = todayYmd();
  const whName = new Map(warehouses.map((w) => [w.id, w.name]));
  const batchesInStock = batches.filter((b) => b.total > 0);

  const levelOf = new Map(levels.map((l) => [l.warehouseId, l.quantity]));
  const onHand = levels.reduce((s, l) => s + l.quantity, 0);
  const outflow = (await stockStats(orgId)).outflow.get(id) ?? 0;
  const cover = daysOfCover(onHand, Math.max(0, outflow));
  const margin = marginPct(product.costPrice, product.sellingPrice);
  const hasReceipt = moves.some((m) => m.type === "receipt");
  const recentMoves = withRunningBalance(moves).reverse().slice(0, 100);
  const lots = await movementLots(orgId, recentMoves.map((m) => m.id));
  const ledger = recentMoves.map((m) => ({ ...m, product: product.name, sku: product.sku, lots: lots.get(m.id) }));
  const code = labelCode(product);
  const preferred = vendors.find((v) => v.id === product.preferredVendorId);

  return (
    <>
      <PageHeader
        title={product.name}
        description={
          <span className="font-mono text-sm">
            {product.sku}
            {product.category ? ` · ${product.category}` : ""}
            {!product.active && " · inactive"}
          </span>
        }
        tabs={INVENTORY_TABS("products")}
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <Link href={`/app/inventory/labels?id=${product.id}${product.trackingMode === "batch" ? "&lots=1" : ""}`} className="inline-flex h-10 items-center rounded-full border border-ink/20 px-4 text-sm hover:border-ink">
              Print labels
            </Link>
            <Link href="/app/inventory/products" className="text-sm text-ink-soft hover:text-ink">
              ← All products
            </Link>
          </div>
        }
      />

      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="On hand" value={<Qty value={onHand} low={product.trackStock && isLowStock(onHand, product.reorderLevel)} />} hint={`Reorder at ${fmtQty(product.reorderLevel)} ${product.unit}`} tone={onHand < 0 ? "rose" : "card"} />
        <Stat label="Stock value" value={formatMoney(Math.round(onHand * product.costPrice), cur)} hint={`Avg. cost ${formatMoney(product.costPrice, cur)}`} tone="mint" />
        <Stat
          label="Days of cover"
          value={cover === null ? "—" : `${Math.floor(cover)}d`}
          hint={outflow > 0 ? `${fmtQty(outflow)} out in last ${COVER_WINDOW_DAYS} days` : "No outflow in last 30 days"}
          tone={cover !== null && cover < 14 ? "peach" : "card"}
        />
        <Stat label="Margin" value={margin === null ? "—" : `${margin.toFixed(1)}%`} hint={`Price ${formatMoney(product.sellingPrice, cur)} · ${tax.name} ${product.taxRate}%`} tone="sky" />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Stock by warehouse">
          <ul className="divide-y divide-line/70 text-sm">
            {warehouses.map((w) => (
              <li key={w.id} className="flex items-center justify-between py-2.5 first:pt-0 last:pb-0">
                <span>
                  {w.name} {w.isDefault && <span className="text-xs text-ink-mute">(default)</span>}
                </span>
                <Qty value={levelOf.get(w.id) ?? 0} />
              </li>
            ))}
          </ul>
          <div className="mt-4 border-t border-line pt-3">
            <BarcodeSvg value={code} height={36} className="mx-auto max-w-56" />
            <p className="mt-1 text-center font-mono text-[11px] tracking-widest text-ink-soft">{code}</p>
          </div>
          {preferred && (
            <p className="mt-4 border-t border-line pt-3 text-sm text-ink-soft">
              Preferred vendor:{" "}
              <Link href={`/app/inventory/vendors/${preferred.id}`} className="font-medium text-ink hover:underline">
                {preferred.name}
              </Link>
            </p>
          )}
        </Card>
        <Card title="Details" className="lg:col-span-2">
          <ProductForm vendors={vendors} product={product} costLocked={hasReceipt} tax={tax} />
        </Card>
      </div>

      <Card title="Stock actions" className="mt-6">
        <StockActionForms
          productId={product.id}
          warehouses={warehouses}
          trackingMode={product.trackingMode}
          batches={batchesInStock.map((b) => ({ id: b.batchId, label: `${b.batchNo}${b.expiryDate ? ` · exp ${b.expiryDate}` : ""} · ${[...b.byWarehouse].map(([w, q]) => `${fmtQty(q)} @ ${whName.get(w) ?? w}`).join(", ")}` }))}
        />
      </Card>

      {product.trackingMode === "batch" && (
        <Card title={`Batches (${batchesInStock.length} in stock)`} className="mt-6">
          {batches.length === 0 ? (
            <EmptyState title="No batches yet">Receive a purchase order or add stock with a batch number.</EmptyState>
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>Batch</Th>
                  <Th>Manufactured</Th>
                  <Th>Expiry</Th>
                  <Th>Warehouses</Th>
                  <Th className="text-right">On hand</Th>
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.batchId}>
                    <Td>
                      <Link href={`/app/inventory/batches/${b.batchId}`} className="font-mono text-sm font-medium hover:underline">
                        {b.batchNo}
                      </Link>
                    </Td>
                    <Td className="text-ink-soft">{b.mfgDate ? formatDate(b.mfgDate) : "—"}</Td>
                    <Td>
                      <ExpiryBadge expiry={b.expiryDate} today={today} />
                    </Td>
                    <Td className="text-ink-soft">{[...b.byWarehouse].map(([w, q]) => `${whName.get(w) ?? w}: ${fmtQty(q)}`).join(" · ") || "—"}</Td>
                    <Td className="text-right tabular-nums">{fmtQty(b.total)}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      )}

      {product.trackingMode === "serial" && (
        <Card title={`Serial numbers (${serials.filter((s) => s.status === "in_stock").length} in stock)`} className="mt-6">
          {serials.length === 0 ? (
            <EmptyState title="No serial numbers yet">Receive a purchase order or add stock with serial numbers.</EmptyState>
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>Serial</Th>
                  <Th>Status</Th>
                  <Th>Warehouse</Th>
                  <Th>Received</Th>
                </tr>
              </thead>
              <tbody>
                {serials.map((sn) => (
                  <tr key={sn.id}>
                    <Td>
                      <Link href={`/app/inventory/serials/${sn.id}`} className="font-mono text-sm font-medium hover:underline">
                        {sn.serialNo}
                      </Link>
                    </Td>
                    <Td className="text-ink-soft">{sn.status === "in_stock" ? "in stock" : "out"}</Td>
                    <Td className="text-ink-soft">{sn.warehouseId ? (whName.get(sn.warehouseId) ?? "—") : "—"}</Td>
                    <Td className="text-ink-soft">{formatDate(sn.receivedAt)}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      )}

      {(boms.length > 0 || builds.length > 0) && (
        <Card
          title="Production"
          className="mt-6"
          actions={
            boms[0] && (
              <Link href={`/app/inventory/manufacturing/boms/${boms.find((b) => b.active)?.id ?? boms[0].id}`} className="text-sm text-ink-soft hover:text-ink">
                View BOM →
              </Link>
            )
          }
        >
          {builds.length === 0 ? (
            <EmptyState title="Not produced yet">Create a production order from the Manufacturing tab.</EmptyState>
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>Order</Th>
                  <Th>Status</Th>
                  <Th className="text-right">Qty</Th>
                  <Th className="text-right">Unit cost</Th>
                </tr>
              </thead>
              <tbody>
                {builds.map(({ order }) => (
                  <tr key={order.id}>
                    <Td>
                      <Link href={`/app/inventory/manufacturing/orders/${order.id}`} className="font-medium hover:underline">
                        {order.number}
                      </Link>
                    </Td>
                    <Td>
                      <StatusBadge value={order.status} />
                    </Td>
                    <Td className="text-right tabular-nums">{fmtQty(order.quantity)}</Td>
                    <Td className="text-right tabular-nums">{order.status === "completed" ? formatMoney(order.unitCost, cur) : "—"}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      )}

      <Card title="Movement ledger" className="mt-6">
        {ledger.length === 0 ? <EmptyState title="No movements yet">Adjust stock or receive a purchase order.</EmptyState> : <MovementTable rows={ledger} showProduct={false} showBalance />}
      </Card>

      <Card title="Purchase history" className="mt-6">
        {poLines.length === 0 ? (
          <EmptyState title="Never purchased">Purchase orders containing this product show up here.</EmptyState>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>PO</Th>
                <Th>Vendor</Th>
                <Th>Date</Th>
                <Th>Status</Th>
                <Th className="text-right">Qty</Th>
                <Th className="text-right">Unit cost</Th>
              </tr>
            </thead>
            <tbody>
              {poLines.map((l, i) => (
                <tr key={`${l.poId}-${i}`}>
                  <Td>
                    <Link href={`/app/inventory/purchase-orders/${l.poId}`} className="font-medium hover:underline">
                      {l.number}
                    </Link>
                  </Td>
                  <Td className="text-ink-soft">{l.vendor}</Td>
                  <Td className="text-ink-soft">{formatDate(l.orderDate)}</Td>
                  <Td>
                    <StatusBadge value={l.status} />
                  </Td>
                  <Td className="text-right tabular-nums">{fmtQty(l.quantity)}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(l.unitCost, cur)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
