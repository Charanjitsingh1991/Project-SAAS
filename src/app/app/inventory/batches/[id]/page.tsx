import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, EmptyState, PageHeader, Stat } from "@/components/app/ui";
import { batchTrace } from "@/lib/batches";
import { formatDate, formatMoney, todayYmd } from "@/lib/format";
import { fmtQty } from "@/lib/inventory";
import { requireWorkspace } from "@/lib/tenancy";
import { ExpiryBadge } from "../../_components/parts";
import { sourceHref, TraceTable } from "../../_components/trace";
import { INVENTORY_TABS } from "../../tabs";

export const metadata: Metadata = { title: "Batch" };

export default async function BatchPage({ params }: { params: Promise<{ id: string }> }) {
  const ws = await requireWorkspace({ module: "inventory" });
  const id = Number((await params).id);
  if (!Number.isInteger(id)) notFound();
  const trace = await batchTrace(ws.org.id, id);
  if (!trace) notFound();
  const { batch, product, sku, unit, levels, history } = trace;
  const onHand = levels.reduce((s, l) => s + l.quantity, 0);
  const received = history.filter((h) => h.quantity > 0).reduce((s, h) => s + h.quantity, 0);
  const origin = sourceHref(batch.sourceType, batch.sourceId);
  const today = todayYmd();

  return (
    <>
      <PageHeader
        title={`Batch ${batch.batchNo}`}
        description={
          <span>
            {product} · <span className="font-mono">{sku}</span>
          </span>
        }
        tabs={INVENTORY_TABS("batches")}
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <Link href={`/app/inventory/labels?id=${batch.productId}&batch=${batch.id}&copies=${Math.max(1, Math.min(100, Math.round(onHand)))}`} className="inline-flex h-10 items-center rounded-full border border-ink/20 px-4 text-sm hover:border-ink">
              Print labels
            </Link>
            <Link href="/app/inventory/batches" className="text-sm text-ink-soft hover:text-ink">
              ← All batches
            </Link>
          </div>
        }
      />
      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="On hand" value={`${fmtQty(onHand)} ${unit}`} tone={onHand > 0 ? "mint" : "card"} />
        <Stat label="Received" value={`${fmtQty(received)} ${unit}`} tone="sky" />
        <Stat label="Expiry" value={<ExpiryBadge expiry={batch.expiryDate} today={today} />} hint={batch.mfgDate ? `Manufactured ${formatDate(batch.mfgDate)}` : undefined} tone="butter" />
        <Stat label="Unit cost" value={formatMoney(batch.unitCost, ws.org.currency)} hint={origin ? "Traced to its source document below" : undefined} tone="card" />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Where it is now">
          {levels.length === 0 ? (
            <EmptyState title="No stock">This batch has been fully issued.</EmptyState>
          ) : (
            <ul className="divide-y divide-line/70 text-sm">
              {levels.map((l) => (
                <li key={l.warehouse} className="flex justify-between py-2.5 first:pt-0 last:pb-0">
                  <span>{l.warehouse}</span>
                  <span className="tabular-nums">{fmtQty(l.quantity)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Where it came from & went" className="lg:col-span-2">
          {history.length === 0 ? <EmptyState title="No movements">Stock adopted from before tracking started has no recorded history.</EmptyState> : <TraceTable rows={history} />}
        </Card>
      </div>
    </>
  );
}
