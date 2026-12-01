import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, Card, EmptyState, PageHeader, Stat } from "@/components/app/ui";
import { serialTrace } from "@/lib/batches";
import { formatDate, formatMoney } from "@/lib/format";
import { requireWorkspace } from "@/lib/tenancy";
import { TraceTable } from "../../_components/trace";
import { INVENTORY_TABS } from "../../tabs";

export const metadata: Metadata = { title: "Serial number" };

export default async function SerialPage({ params }: { params: Promise<{ id: string }> }) {
  const ws = await requireWorkspace({ module: "inventory" });
  const id = Number((await params).id);
  if (!Number.isInteger(id)) notFound();
  const trace = await serialTrace(ws.org.id, id);
  if (!trace) notFound();
  const { serial, product, sku, warehouse, history } = trace;

  return (
    <>
      <PageHeader
        title={`S/N ${serial.serialNo}`}
        description={
          <span>
            {product} · <span className="font-mono">{sku}</span>
          </span>
        }
        tabs={INVENTORY_TABS("batches")}
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <Link href={`/app/inventory/labels?id=${serial.productId}&serial=${serial.id}`} className="inline-flex h-10 items-center rounded-full border border-ink/20 px-4 text-sm hover:border-ink">
              Print label
            </Link>
            <Link href="/app/inventory/batches?view=serials" className="text-sm text-ink-soft hover:text-ink">
              ← All serials
            </Link>
          </div>
        }
      />
      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <Stat label="Status" value={<Badge tone={serial.status === "in_stock" ? "mint" : "card"}>{serial.status === "in_stock" ? "in stock" : "out"}</Badge>} tone="card" />
        <Stat label="Location" value={warehouse ?? "—"} hint={serial.status === "out" ? "Left the workspace" : undefined} tone="sky" />
        <Stat label="Received" value={formatDate(serial.receivedAt)} hint={`Cost ${formatMoney(serial.unitCost, ws.org.currency)}`} tone="butter" />
      </div>
      <Card title="History">{history.length === 0 ? <EmptyState title="No movements">Serials adopted from before tracking started have no recorded history.</EmptyState> : <TraceTable rows={history} />}</Card>
    </>
  );
}
