import { ActionForm, Input, Select, SubmitButton, Textarea } from "@/components/app/forms";
import { adjustStock, issueStock, transferStock } from "../actions";

type Wh = { id: number; name: string };
export type BatchOption = { id: number; label: string };

/** Batch / serial controls for a stock form: pick what leaves (default FEFO / oldest-first) and describe what arrives. */
function TrackingFields({ mode, batches, incoming, outgoing }: { mode: "none" | "batch" | "serial"; batches: BatchOption[]; incoming?: boolean; outgoing?: boolean }) {
  if (mode === "none") return null;
  return (
    <details className="rounded-xl border border-line px-3 py-2 text-sm">
      <summary className="cursor-pointer text-xs font-medium text-ink-soft">{mode === "batch" ? "Batch details" : "Serial numbers"} (optional pick / required for stock in)</summary>
      <div className="mt-3 space-y-3">
        {outgoing && mode === "batch" && (
          <Select label="Take from batch (default: first expiry first)" name="pickBatch" placeholder="Auto — FEFO" options={batches.map((b) => ({ value: b.id, label: b.label }))} />
        )}
        {outgoing && mode === "serial" && <Textarea label="Serial numbers to remove (default: oldest first)" name="pickSerials" rows={2} />}
        {incoming && mode === "batch" && (
          <>
            <Input label="Batch number (when adding)" name="batchNo" placeholder="Auto if blank" />
            <div className="grid grid-cols-2 gap-3">
              <Input label="Manufactured" name="mfgDate" type="date" />
              <Input label="Expiry" name="expiryDate" type="date" />
            </div>
          </>
        )}
        {incoming && mode === "serial" && <Textarea label="Serial numbers to add (one per line)" name="serials" rows={3} />}
      </div>
    </details>
  );
}

export function StockActionForms({
  productId,
  warehouses,
  trackingMode = "none",
  batches = [],
}: {
  productId: number;
  warehouses: Wh[];
  trackingMode?: "none" | "batch" | "serial";
  batches?: BatchOption[];
}) {
  const opts = warehouses.map((w) => ({ value: w.id, label: w.name }));
  const def = warehouses[0]?.id;
  return (
    <div className="grid gap-5 lg:grid-cols-3">
      <ActionForm action={adjustStock} className="space-y-3 rounded-2xl border border-line p-4">
        <h3 className="font-display font-semibold">Adjust stock</h3>
        <input type="hidden" name="productId" value={productId} />
        <Select label="Warehouse" name="warehouseId" options={opts} defaultValue={def} />
        <Input label="Quantity (+ / −)" name="quantity" inputMode="decimal" placeholder="-3 or 10" />
        <Input label="Reason" name="reason" placeholder="Cycle count, damage…" />
        <TrackingFields mode={trackingMode} batches={batches} incoming outgoing />
        <SubmitButton variant="outline">Adjust</SubmitButton>
      </ActionForm>
      <ActionForm action={issueStock} className="space-y-3 rounded-2xl border border-line p-4">
        <h3 className="font-display font-semibold">Issue stock</h3>
        <input type="hidden" name="productId" value={productId} />
        <Select label="Warehouse" name="warehouseId" options={opts} defaultValue={def} />
        <Input label="Quantity" name="quantity" inputMode="decimal" placeholder="0" />
        <Input label="Note" name="note" placeholder="Internal use, sample…" />
        <TrackingFields mode={trackingMode} batches={batches} outgoing />
        <SubmitButton variant="outline">Issue</SubmitButton>
      </ActionForm>
      <ActionForm action={transferStock} className="space-y-3 rounded-2xl border border-line p-4">
        <h3 className="font-display font-semibold">Transfer</h3>
        <input type="hidden" name="productId" value={productId} />
        <div className="grid grid-cols-2 gap-3">
          <Select label="From" name="fromId" options={opts} defaultValue={def} />
          <Select label="To" name="toId" options={opts} defaultValue={warehouses[1]?.id ?? def} />
        </div>
        <Input label="Quantity" name="quantity" inputMode="decimal" placeholder="0" />
        <TrackingFields mode={trackingMode} batches={batches} outgoing />
        <SubmitButton variant="outline">Transfer</SubmitButton>
      </ActionForm>
    </div>
  );
}
