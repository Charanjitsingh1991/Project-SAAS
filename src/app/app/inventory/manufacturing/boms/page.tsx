import type { Metadata } from "next";
import Link from "next/link";
import { and, eq } from "drizzle-orm";
import { Badge, Card, EmptyState, PageHeader, Table, Td, Th } from "@/components/app/ui";
import { db, schema } from "@/db";
import { formatMoney } from "@/lib/format";
import { fmtQty } from "@/lib/inventory";
import { bomRollUp, loadBoms } from "@/lib/manufacturing";
import { requireWorkspace } from "@/lib/tenancy";
import { BomForm } from "../../_components/bom-form";
import { INVENTORY_TABS } from "../../tabs";

export const metadata: Metadata = { title: "Bills of materials" };

export default async function BomsPage() {
  const ws = await requireWorkspace({ module: "inventory" });
  const orgId = ws.org.id;
  const cur = ws.org.currency;
  const [boms, products] = await Promise.all([
    loadBoms(orgId),
    db.select({ id: schema.products.id, name: schema.products.name, sku: schema.products.sku, unit: schema.products.unit, trackStock: schema.products.trackStock }).from(schema.products).where(and(eq(schema.products.orgId, orgId), eq(schema.products.active, true))).orderBy(schema.products.sku),
  ]);
  const byId = new Map(products.map((p) => [p.id, p]));
  const costs = await Promise.all(boms.map((b) => bomRollUp(orgId, b.id, b.outputQty)));
  const manufactured = new Set(boms.filter((b) => b.active).map((b) => b.productId));

  return (
    <>
      <PageHeader
        title="Bills of materials"
        description="What each finished product is made from, with scrap and labour / overhead per unit."
        tabs={INVENTORY_TABS("manufacturing")}
        actions={
          <Link href="/app/inventory/manufacturing" className="text-sm text-ink-soft hover:text-ink">
            ← Production orders
          </Link>
        }
      />
      <Card title={`BOMs (${boms.length})`}>
        {boms.length === 0 ? (
          <EmptyState title="No BOMs yet">Create your first bill of materials below.</EmptyState>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>BOM</Th>
                <Th>Finished product</Th>
                <Th className="text-right">Output</Th>
                <Th className="text-right">Components</Th>
                <Th className="text-right">Cost / unit</Th>
                <Th>Status</Th>
              </tr>
            </thead>
            <tbody>
              {boms.map((b, i) => {
                const p = byId.get(b.productId);
                return (
                  <tr key={b.id}>
                    <Td>
                      <Link href={`/app/inventory/manufacturing/boms/${b.id}`} className="font-medium hover:underline">
                        {b.name}
                      </Link>
                    </Td>
                    <Td>
                      {p?.name ?? "—"}
                      <p className="font-mono text-xs text-ink-mute">{p?.sku}</p>
                    </Td>
                    <Td className="text-right tabular-nums">{fmtQty(b.outputQty)}</Td>
                    <Td className="text-right tabular-nums">
                      {b.lines.length}
                      {b.lines.some((l) => manufactured.has(l.componentId)) && <span className="ml-1 text-xs text-ink-mute">multi-level</span>}
                    </Td>
                    <Td className="text-right tabular-nums">{formatMoney(costs[i].perUnit, cur)}</Td>
                    <Td>{b.active ? <Badge tone="mint">active</Badge> : <Badge tone="card">inactive</Badge>}</Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>
      <Card title="New BOM" className="mt-6">
        <BomForm products={products.filter((p) => p.trackStock)} currency={cur} />
      </Card>
    </>
  );
}
