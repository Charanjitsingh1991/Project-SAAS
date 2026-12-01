import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { ActionButton } from "@/components/app/forms";
import { Badge, Card, EmptyState, PageHeader, Stat, Table, Td, Th } from "@/components/app/ui";
import { db, schema } from "@/db";
import { formatMoney } from "@/lib/format";
import { fmtQty } from "@/lib/inventory";
import { getWarehouses } from "@/lib/inventory-data";
import { explodeBom, indexBoms, rollUpCost } from "@/lib/inventory-bom";
import { bomRollUp, loadBoms } from "@/lib/manufacturing";
import { requireWorkspace } from "@/lib/tenancy";
import { deleteBom } from "../../../mfg-actions";
import { BomForm } from "../../../_components/bom-form";
import { ErrorBanner } from "../../../_components/parts";
import { ProductionOrderForm } from "../../../_components/production-order-form";
import { INVENTORY_TABS } from "../../../tabs";

export const metadata: Metadata = { title: "Bill of materials" };

export default async function BomPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }> }) {
  const ws = await requireWorkspace({ module: "inventory" });
  const id = Number((await params).id);
  if (!Number.isInteger(id)) notFound();
  const sp = await searchParams;
  const orgId = ws.org.id;
  const cur = ws.org.currency;

  const [all, products, warehouses, orderCount] = await Promise.all([
    loadBoms(orgId),
    db.select().from(schema.products).where(eq(schema.products.orgId, orgId)).orderBy(schema.products.sku),
    getWarehouses(orgId),
    db.$count(schema.productionOrders, and(eq(schema.productionOrders.bomId, id), eq(schema.productionOrders.orgId, orgId))),
  ]);
  const bom = all.find((b) => b.id === id);
  if (!bom) notFound();
  const byId = new Map(products.map((p) => [p.id, p]));
  const finished = byId.get(bom.productId);
  const index = new Map(indexBoms(all.filter((b) => b.active))).set(bom.productId, bom);
  const costOf = (pid: number) => byId.get(pid)?.costPrice ?? 0;
  const cost = await bomRollUp(orgId, id, bom.outputQty);
  const { tree } = explodeBom(index, bom.productId, bom.outputQty);

  return (
    <>
      <PageHeader
        title={bom.name}
        description={
          <span>
            {finished?.name} · <span className="font-mono">{finished?.sku}</span> · makes {fmtQty(bom.outputQty)} {finished?.unit}
          </span>
        }
        tabs={INVENTORY_TABS("manufacturing")}
        actions={
          <div className="flex flex-wrap items-center gap-3">
            {orderCount === 0 && (
              <ActionButton action={deleteBom} fields={{ id }} confirm={`Delete ${bom.name}?`} className="h-10 px-4 text-signal">
                Delete
              </ActionButton>
            )}
            <Link href="/app/inventory/manufacturing/boms" className="text-sm text-ink-soft hover:text-ink">
              ← All BOMs
            </Link>
          </div>
        }
      />
      <ErrorBanner message={sp.error} />

      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Material" value={formatMoney(cost.material, cur)} hint={`For ${fmtQty(bom.outputQty)} ${finished?.unit ?? ""}`} tone="sky" />
        <Stat label="Labour" value={formatMoney(cost.labour, cur)} hint={`${formatMoney(bom.labourPerUnit, cur)} per unit`} tone="butter" />
        <Stat label="Overhead" value={formatMoney(cost.overhead, cur)} hint={`${formatMoney(bom.overheadPerUnit, cur)} per unit`} tone="lilac" />
        <Stat label="Rolled-up cost / unit" value={formatMoney(cost.perUnit, cur)} hint={`Total ${formatMoney(cost.total, cur)}`} tone="mint" />
      </div>

      <Card title="Multi-level structure">
        {tree.length === 0 ? (
          <EmptyState title="No components">Add components below.</EmptyState>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Component</Th>
                <Th className="text-right">Qty needed</Th>
                <Th className="text-right">Unit cost</Th>
                <Th className="text-right">Cost</Th>
              </tr>
            </thead>
            <tbody>
              {tree.map((r, i) => {
                const p = byId.get(r.productId);
                const roll = r.manufactured ? rollUpCost(index, r.productId, r.quantity, costOf) : null;
                const lineCost = roll ? roll.total : Math.round(r.quantity * costOf(r.productId));
                return (
                  <tr key={`${r.productId}-${i}`}>
                    <Td>
                      <span style={{ paddingLeft: (r.level - 1) * 20 }} className="inline-flex items-center gap-2">
                        {r.level > 1 && <span className="text-ink-mute">↳</span>}
                        <Link href={`/app/inventory/products/${r.productId}`} className="font-medium hover:underline">
                          {p?.name ?? "—"}
                        </Link>
                        <span className="font-mono text-xs text-ink-mute">{p?.sku}</span>
                        {r.manufactured && <Badge tone="lilac">manufactured</Badge>}
                      </span>
                    </Td>
                    <Td className="text-right tabular-nums">
                      {fmtQty(r.quantity)} {p?.unit}
                    </Td>
                    <Td className="text-right tabular-nums">{formatMoney(roll ? Math.round(roll.total / (r.quantity || 1)) : costOf(r.productId), cur)}</Td>
                    <Td className={`text-right tabular-nums ${r.level > 1 ? "text-ink-mute" : ""}`}>{formatMoney(lineCost, cur)}</Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
        <p className="mt-3 text-xs text-ink-mute">Quantities include scrap. Manufactured components are valued at their own rolled-up cost; their materials are listed beneath them and counted once.</p>
      </Card>

      <Card title="Edit BOM" className="mt-6">
        <BomForm
          products={products.filter((p) => p.trackStock && p.active)}
          currency={cur}
          bom={{ id: bom.id, productId: bom.productId, name: bom.name, outputQty: bom.outputQty, labourPerUnit: bom.labourPerUnit, overheadPerUnit: bom.overheadPerUnit, active: bom.active, notes: bom.notes, lines: bom.lines }}
        />
      </Card>

      {bom.active && (
        <Card title="Produce" className="mt-6">
          <ProductionOrderForm boms={[{ id: bom.id, label: `${finished?.name} — ${bom.name}` }]} warehouses={warehouses} defaultBomId={bom.id} />
        </Card>
      )}
    </>
  );
}
