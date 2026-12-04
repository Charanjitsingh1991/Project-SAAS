import Link from "next/link";
import { Table, Td, Th } from "@/components/app/ui";
import { formatDateTime } from "@/lib/format";
import { QtyDelta, TypeBadge } from "./movement-table";

export function sourceHref(sourceType: string | null, sourceId: number | null) {
  if (!sourceId) return null;
  if (sourceType === "purchase_order") return `/app/inventory/purchase-orders/${sourceId}`;
  if (sourceType === "production_order") return `/app/inventory/manufacturing/orders/${sourceId}`;
  if (sourceType === "stock_count") return `/app/inventory/stock-counts/${sourceId}`;
  if (sourceType === "invoice" || sourceType === "invoice_void") return `/app/finance/invoices/${sourceId}`;
  return null;
}

export type TraceRow = {
  id: number;
  createdAt: Date;
  type: string;
  quantity: number;
  reference: string | null;
  note: string | null;
  sourceType: string | null;
  sourceId: number | null;
  warehouse: string;
};

/** Chronological receipt → issue history of one batch or serial. */
export function TraceTable({ rows }: { rows: TraceRow[] }) {
  return (
    <Table>
      <thead>
        <tr>
          <Th>Date</Th>
          <Th>Event</Th>
          <Th className="text-right">Qty</Th>
          <Th>Warehouse</Th>
          <Th>Document</Th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const href = sourceHref(r.sourceType, r.sourceId);
          return (
            <tr key={r.id}>
              <Td className="whitespace-nowrap text-ink-soft">{formatDateTime(r.createdAt)}</Td>
              <Td>
                <TypeBadge type={r.type} />
              </Td>
              <Td className="text-right">
                <QtyDelta value={r.quantity} />
              </Td>
              <Td className="text-ink-soft">{r.warehouse}</Td>
              <Td className="text-ink-soft">
                {href ? (
                  <Link href={href} className="font-medium text-ink hover:underline">
                    {r.reference ?? r.sourceType}
                  </Link>
                ) : (
                  (r.reference ?? "—")
                )}
                {r.note && <p className="text-xs text-ink-mute">{r.note}</p>}
              </Td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}
