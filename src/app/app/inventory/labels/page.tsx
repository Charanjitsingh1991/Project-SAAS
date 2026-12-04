import type { Metadata } from "next";
import { and, eq } from "drizzle-orm";
import { Card, EmptyState, PageHeader } from "@/components/app/ui";
import { db, schema } from "@/db";
import { labelCode } from "@/lib/barcode";
import { productBatches } from "@/lib/batches";
import { formatDate, formatMoney } from "@/lib/format";
import { getProductsWithStock } from "@/lib/inventory-data";
import { requireWorkspace } from "@/lib/tenancy";
import { BarcodeSvg } from "../_components/barcode-svg";
import { filterInput } from "../_components/parts";
import { PrintButton } from "../_components/print-button";
import { INVENTORY_TABS } from "../tabs";

export const metadata: Metadata = { title: "Barcode labels" };

const MAX_LABELS = 500;
const asList = (v: string | string[] | undefined) => (Array.isArray(v) ? v : v ? [v] : []);

type Label = { key: string; name: string; sku: string; price: number | null; code: string; lot?: string };

export default async function LabelsPage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string | string[]; copies?: string; noprice?: string; lots?: string; batch?: string; serial?: string }>;
}) {
  const ws = await requireWorkspace({ module: "inventory" });
  const sp = await searchParams;
  const orgId = ws.org.id;
  const cur = ws.org.currency;
  const products = await getProductsWithStock(orgId);
  const ids = new Set(asList(sp.id).map(Number).filter((n) => Number.isInteger(n) && n > 0));
  const selected = products.filter((p) => ids.has(p.id));
  const copies = Math.min(100, Math.max(1, Math.floor(Number(sp.copies)) || 1));
  const showPrice = sp.noprice !== "1";
  const perBatch = sp.lots === "1";

  const labels: Label[] = [];
  for (const p of selected) {
    const base = { name: p.name, sku: p.sku, price: showPrice ? p.sellingPrice : null };
    const push = (extra: { code?: string; lot?: string; tag: string }, n: number) => {
      for (let i = 0; i < n; i++) labels.push({ ...base, code: extra.code ?? labelCode(p), lot: extra.lot, key: `${p.id}-${extra.tag}-${i}` });
    };
    if (sp.serial) {
      const [s] = await db
        .select({ id: schema.stockSerials.id, serialNo: schema.stockSerials.serialNo })
        .from(schema.stockSerials)
        .where(and(eq(schema.stockSerials.id, Number(sp.serial)), eq(schema.stockSerials.orgId, orgId), eq(schema.stockSerials.productId, p.id)))
        .limit(1);
      if (s) push({ code: s.serialNo, lot: `S/N ${s.serialNo}`, tag: `s${s.id}` }, copies);
      continue;
    }
    if (p.trackingMode === "batch" && (sp.batch || perBatch)) {
      const batches = (await productBatches(orgId, p.id)).filter((b) => (sp.batch ? b.batchId === Number(sp.batch) : b.total > 0));
      for (const b of batches) push({ lot: `Batch ${b.batchNo}${b.expiryDate ? ` · Exp ${formatDate(b.expiryDate)}` : ""}`, tag: `b${b.batchId}` }, copies);
      continue;
    }
    push({ tag: "p" }, copies);
  }
  const sheet = labels.slice(0, MAX_LABELS);

  return (
    <>
      <div className="print:hidden">
        <PageHeader
          title="Barcode labels"
          description="Code 128 labels with name, SKU, price and batch / expiry — print on a label sheet or a thermal printer."
          tabs={INVENTORY_TABS("labels")}
          actions={sheet.length > 0 && <PrintButton />}
        />

        <form className="mb-6">
          <Card title="Choose products">
            {products.length === 0 ? (
              <EmptyState title="No products yet">Add products first, then print their labels.</EmptyState>
            ) : (
              <>
                <div className="max-h-72 overflow-y-auto rounded-xl border border-line">
                  <table className="w-full text-sm">
                    <tbody>
                      {products.map((p) => (
                        <tr key={p.id} className="border-b border-line/60 last:border-0">
                          <td className="w-10 py-2 pl-3">
                            <input type="checkbox" name="id" value={p.id} defaultChecked={ids.has(p.id)} aria-label={`Label ${p.name}`} className="size-4 accent-ink" />
                          </td>
                          <td className="py-2 pr-3">{p.name}</td>
                          <td className="py-2 pr-3 font-mono text-xs text-ink-mute">{p.sku}</td>
                          <td className="py-2 pr-3 font-mono text-xs text-ink-mute">{p.barcode ?? "—"}</td>
                          <td className="py-2 pr-3 text-xs capitalize text-ink-soft">{p.trackingMode === "none" ? "" : p.trackingMode}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
                  <label className="flex items-center gap-2">
                    Copies
                    <input name="copies" type="number" min={1} max={100} defaultValue={copies} className={`${filterInput} w-20`} />
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" name="noprice" value="1" defaultChecked={!showPrice} className="size-4 accent-ink" /> Hide price
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" name="lots" value="1" defaultChecked={perBatch} className="size-4 accent-ink" /> One label set per batch (batch products)
                  </label>
                  <button className="h-10 rounded-full bg-ink px-5 text-sm font-medium text-paper hover:bg-ink/85">Generate sheet</button>
                </div>
              </>
            )}
          </Card>
        </form>
      </div>

      {sheet.length > 0 && (
        <section aria-label="Label sheet">
          <p className="mb-3 text-sm text-ink-soft print:hidden">
            {sheet.length} label{sheet.length === 1 ? "" : "s"}
            {labels.length > MAX_LABELS && ` (capped at ${MAX_LABELS})`}
          </p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 print:grid-cols-3 print:gap-2">
            {sheet.map((l) => (
              <div key={l.key} className="break-inside-avoid rounded-lg border border-dashed border-ink/40 bg-white p-3 text-center text-black">
                <p className="truncate text-sm font-semibold">{l.name}</p>
                <p className="font-mono text-[11px]">{l.sku}</p>
                <div className="my-1.5">
                  <BarcodeSvg value={l.code} height={40} />
                </div>
                <p className="font-mono text-[11px] tracking-widest">{l.code}</p>
                {l.lot && <p className="mt-0.5 text-[11px]">{l.lot}</p>}
                {l.price !== null && <p className="mt-0.5 text-sm font-semibold">{formatMoney(l.price, cur)}</p>}
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
