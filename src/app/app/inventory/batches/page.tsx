import type { Metadata } from "next";
import Link from "next/link";
import { and, asc, desc, eq, like, or } from "drizzle-orm";
import { Badge, Card, EmptyState, PageHeader, Stat, Table, Td, Th } from "@/components/app/ui";
import { db, schema } from "@/db";
import { listBatches } from "@/lib/batches";
import { formatDate, todayYmd } from "@/lib/format";
import { expiryStatus } from "@/lib/inventory-batches";
import { fmtQty } from "@/lib/inventory";
import { requireWorkspace } from "@/lib/tenancy";
import { ExpiryBadge, filterInput } from "../_components/parts";
import { INVENTORY_TABS } from "../tabs";

export const metadata: Metadata = { title: "Batches & serials" };

export default async function BatchesPage({ searchParams }: { searchParams: Promise<{ view?: string; q?: string; status?: string }> }) {
  const ws = await requireWorkspace({ module: "inventory" });
  const sp = await searchParams;
  const orgId = ws.org.id;
  const view = sp.view === "serials" ? "serials" : "batches";
  const q = (sp.q ?? "").trim();
  const today = todayYmd();

  const tab = (v: string, label: string) => (
    <Link href={`/app/inventory/batches?view=${v}`} className={`rounded-full px-4 py-1.5 text-sm ${view === v ? "bg-ink text-paper" : "border border-line hover:border-ink"}`}>
      {label}
    </Link>
  );

  let body: React.ReactNode;
  let stats: React.ReactNode = null;

  if (view === "batches") {
    const all = await listBatches(orgId, { q });
    const withStock = all.filter((b) => b.quantity > 0);
    const rows = sp.status === "expiring" ? withStock.filter((b) => expiryStatus(b.expiryDate, today, 30) === "expiring") : sp.status === "expired" ? withStock.filter((b) => expiryStatus(b.expiryDate, today) === "expired") : sp.status === "empty" ? all.filter((b) => b.quantity <= 0) : withStock;
    stats = (
      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <Stat label="Batches in stock" value={withStock.length} tone="sky" />
        <Stat label="Expiring ≤ 30 days" value={withStock.filter((b) => expiryStatus(b.expiryDate, today, 30) === "expiring").length} tone="butter" />
        <Stat label="Expired with stock" value={withStock.filter((b) => expiryStatus(b.expiryDate, today) === "expired").length} tone={withStock.some((b) => expiryStatus(b.expiryDate, today) === "expired") ? "rose" : "card"} />
      </div>
    );
    body = rows.length === 0 ? (
      <EmptyState title="No batches">Batches appear when batch-tracked products are received, produced or adjusted in.</EmptyState>
    ) : (
      <Table>
        <thead>
          <tr>
            <Th>Batch</Th>
            <Th>Product</Th>
            <Th>Manufactured</Th>
            <Th>Expiry</Th>
            <Th className="text-right">On hand</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((b) => (
            <tr key={b.batchId}>
              <Td>
                <Link href={`/app/inventory/batches/${b.batchId}`} className="font-mono text-sm font-medium hover:underline">
                  {b.batchNo}
                </Link>
              </Td>
              <Td>
                <Link href={`/app/inventory/products/${b.productId}`} className="hover:underline">
                  {b.product}
                </Link>
                <p className="font-mono text-xs text-ink-mute">{b.sku}</p>
              </Td>
              <Td className="text-ink-soft">{b.mfgDate ? formatDate(b.mfgDate) : "—"}</Td>
              <Td>
                <ExpiryBadge expiry={b.expiryDate} today={today} />
              </Td>
              <Td className="text-right tabular-nums">{fmtQty(b.quantity)}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
    );
  } else {
    const conds = [eq(schema.stockSerials.orgId, orgId)];
    if (q) conds.push(or(like(schema.stockSerials.serialNo, `%${q}%`), like(schema.products.name, `%${q}%`), like(schema.products.sku, `%${q}%`))!);
    if (sp.status === "in_stock" || sp.status === "out") conds.push(eq(schema.stockSerials.status, sp.status));
    const rows = await db
      .select({ id: schema.stockSerials.id, serialNo: schema.stockSerials.serialNo, status: schema.stockSerials.status, productId: schema.products.id, product: schema.products.name, sku: schema.products.sku, warehouse: schema.warehouses.name, receivedAt: schema.stockSerials.receivedAt })
      .from(schema.stockSerials)
      .innerJoin(schema.products, eq(schema.stockSerials.productId, schema.products.id))
      .leftJoin(schema.warehouses, eq(schema.stockSerials.warehouseId, schema.warehouses.id))
      .where(and(...conds))
      .orderBy(asc(schema.stockSerials.status), desc(schema.stockSerials.id))
      .limit(500);
    body = rows.length === 0 ? (
      <EmptyState title="No serial numbers">Serial numbers appear when serial-tracked products are received or adjusted in.</EmptyState>
    ) : (
      <Table>
        <thead>
          <tr>
            <Th>Serial</Th>
            <Th>Product</Th>
            <Th>Status</Th>
            <Th>Warehouse</Th>
            <Th>Received</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s.id}>
              <Td>
                <Link href={`/app/inventory/serials/${s.id}`} className="font-mono text-sm font-medium hover:underline">
                  {s.serialNo}
                </Link>
              </Td>
              <Td>
                <Link href={`/app/inventory/products/${s.productId}`} className="hover:underline">
                  {s.product}
                </Link>
                <p className="font-mono text-xs text-ink-mute">{s.sku}</p>
              </Td>
              <Td>
                <Badge tone={s.status === "in_stock" ? "mint" : "card"}>{s.status === "in_stock" ? "in stock" : "out"}</Badge>
              </Td>
              <Td className="text-ink-soft">{s.warehouse ?? "—"}</Td>
              <Td className="text-ink-soft">{formatDate(s.receivedAt)}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
    );
  }

  return (
    <>
      <PageHeader title="Batches & serials" description="Trace every lot and serial number from receipt to issue. Expiring stock is issued first." tabs={INVENTORY_TABS("batches")} />
      <div className="mb-5 flex flex-wrap items-center gap-2">
        {tab("batches", "Batches")}
        {tab("serials", "Serial numbers")}
      </div>
      {stats}
      <form className="mb-5 flex flex-wrap gap-2">
        <input type="hidden" name="view" value={view} />
        <input name="q" defaultValue={q} placeholder={view === "batches" ? "Batch number or product" : "Serial number or product"} aria-label="Search" className={`${filterInput} w-72 max-w-full`} />
        <select name="status" defaultValue={sp.status ?? ""} aria-label="Status" className={filterInput}>
          {view === "batches" ? (
            <>
              <option value="">In stock</option>
              <option value="expiring">Expiring ≤ 30 days</option>
              <option value="expired">Expired</option>
              <option value="empty">Depleted</option>
            </>
          ) : (
            <>
              <option value="">All</option>
              <option value="in_stock">In stock</option>
              <option value="out">Out</option>
            </>
          )}
        </select>
        <button className="h-10 rounded-full border border-ink/20 px-4 text-sm hover:border-ink">Filter</button>
      </form>
      <Card title={view === "batches" ? "Batches" : "Serial numbers"}>{body}</Card>
    </>
  );
}
