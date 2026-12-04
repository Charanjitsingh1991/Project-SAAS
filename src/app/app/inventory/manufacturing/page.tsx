import type { Metadata } from "next";
import Link from "next/link";
import { Card, EmptyState, PageHeader, Stat, StatusBadge, Table, Td, Th } from "@/components/app/ui";
import { formatDate, formatMoney } from "@/lib/format";
import { fmtQty } from "@/lib/inventory";
import { getWarehouses } from "@/lib/inventory-data";
import { listProductionOrders, loadBoms } from "@/lib/manufacturing";
import { requireWorkspace } from "@/lib/tenancy";
import { PrimaryLink } from "../_components/parts";
import { ProductionOrderForm } from "../_components/production-order-form";
import { INVENTORY_TABS } from "../tabs";
import { db, schema } from "@/db";
import { eq } from "drizzle-orm";

export const metadata: Metadata = { title: "Manufacturing" };

export default async function ManufacturingPage() {
  const ws = await requireWorkspace({ module: "inventory" });
  const orgId = ws.org.id;
  const cur = ws.org.currency;
  const [orders, boms, warehouses, products] = await Promise.all([
    listProductionOrders(orgId),
    loadBoms(orgId, { activeOnly: true }),
    getWarehouses(orgId),
    db.select({ id: schema.products.id, name: schema.products.name }).from(schema.products).where(eq(schema.products.orgId, orgId)),
  ]);
  const nameOf = new Map(products.map((p) => [p.id, p.name]));
  const open = orders.filter((o) => o.order.status === "draft" || o.order.status === "released");
  const done = orders.filter((o) => o.order.status === "completed");

  return (
    <>
      <PageHeader
        title="Manufacturing"
        description="Bills of materials and production orders — components are consumed and finished goods received at rolled-up cost."
        tabs={INVENTORY_TABS("manufacturing")}
        actions={<PrimaryLink href="/app/inventory/manufacturing/boms">Bills of materials</PrimaryLink>}
      />
      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <Stat label="Active BOMs" value={boms.length} tone="sky" />
        <Stat label="Open orders" value={open.length} hint="Draft or released" tone={open.length ? "butter" : "card"} />
        <Stat label="Completed" value={done.length} hint={`${formatMoney(done.reduce((s, o) => s + o.order.totalCost, 0), cur)} produced at cost`} tone="mint" />
      </div>

      <Card title="Production orders">
        {orders.length === 0 ? (
          <EmptyState title="No production orders">Create a BOM, then start a production order below.</EmptyState>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Order</Th>
                <Th>Product</Th>
                <Th>Status</Th>
                <Th className="text-right">Qty</Th>
                <Th>Warehouse</Th>
                <Th>Date</Th>
                <Th className="text-right">Unit cost</Th>
              </tr>
            </thead>
            <tbody>
              {orders.map(({ order, product, sku, warehouse }) => (
                <tr key={order.id}>
                  <Td>
                    <Link href={`/app/inventory/manufacturing/orders/${order.id}`} className="font-medium hover:underline">
                      {order.number}
                    </Link>
                  </Td>
                  <Td>
                    {product}
                    <p className="font-mono text-xs text-ink-mute">{sku}</p>
                  </Td>
                  <Td>
                    <StatusBadge value={order.status} />
                  </Td>
                  <Td className="text-right tabular-nums">{fmtQty(order.quantity)}</Td>
                  <Td className="text-ink-soft">{warehouse}</Td>
                  <Td className="text-ink-soft">{order.completedAt ? formatDate(order.completedAt) : order.plannedDate ? formatDate(order.plannedDate) : "—"}</Td>
                  <Td className="text-right tabular-nums">{order.status === "completed" ? formatMoney(order.unitCost, cur) : "—"}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <Card title="New production order" className="mt-6">
        {boms.length === 0 ? (
          <EmptyState title="No active BOM">
            <Link href="/app/inventory/manufacturing/boms" className="underline">
              Create a bill of materials
            </Link>{" "}
            first.
          </EmptyState>
        ) : (
          <ProductionOrderForm boms={boms.map((b) => ({ id: b.id, label: `${nameOf.get(b.productId) ?? "Product"} — ${b.name}` }))} warehouses={warehouses} />
        )}
      </Card>
    </>
  );
}
