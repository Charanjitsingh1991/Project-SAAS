"use client";

import { Loader2 } from "lucide-react";
import { useFormStatus } from "react-dom";
import { receivePo } from "../actions";
import { ScanField } from "./scan";

export type ReceiveLine = {
  lineId: number;
  productId: number;
  name: string;
  sku: string;
  unit: string;
  quantity: number;
  mode: "none" | "batch" | "serial";
  codes: string[];
  batchNo: string;
  mfgDate: string;
  expiryDate: string;
  serials: string;
};

const field = "h-9 w-full rounded-lg border border-line bg-paper/60 px-2 text-sm outline-none focus:border-ink focus:bg-card";

function ReceiveSubmit() {
  const { pending } = useFormStatus();
  return (
    <button disabled={pending} className="inline-flex h-10 items-center gap-2 rounded-full bg-ink px-5 text-sm font-medium text-paper hover:bg-ink/85 disabled:opacity-50">
      {pending && <Loader2 className="size-4 animate-spin" />} Receive into stock
    </button>
  );
}

/** Receiving desk: scan items to jump to their batch / serial fields, then receive the whole PO. */
export function ReceivePanel({ poId, poNumber, warehouse, lines }: { poId: number; poNumber: string; warehouse: string; lines: ReceiveLine[] }) {
  const tracked = lines.some((l) => l.mode !== "none");
  return (
    <form
      action={receivePo}
      onSubmit={(e) => {
        if (!window.confirm(`Receive ${poNumber} into ${warehouse}? Stock is added and a bill is created.`)) e.preventDefault();
      }}
      className="mb-6 rounded-[20px] border border-line bg-card p-5"
    >
      <input type="hidden" name="id" value={poId} />
      <h2 className="font-display text-lg font-semibold">Receive goods</h2>
      <p className="mb-4 text-sm text-ink-soft">
        {tracked ? "Enter batch and serial details for tracked products. " : ""}Scan an item’s barcode to jump to its line.
      </p>
      <ScanField items={lines.map((l) => ({ id: l.productId, name: l.name, codes: l.codes }))} targetPrefix="rcv-" label="Scan item barcode or SKU" />
      <div className="space-y-3">
        {lines.map((l) => (
          <div key={l.lineId} className="rounded-xl border border-line/80 p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-sm font-medium">
                {l.name} <span className="font-mono text-xs text-ink-mute">{l.sku}</span>
              </p>
              <p className="text-sm tabular-nums text-ink-soft">
                {l.quantity} {l.unit}
              </p>
            </div>
            {l.mode === "batch" && (
              <div className="mt-2 grid gap-2 sm:grid-cols-3">
                <label className="block text-xs text-ink-soft">
                  Batch number
                  <input id={`rcv-${l.productId}`} name={`batch_${l.lineId}`} defaultValue={l.batchNo} placeholder={`Auto (${poNumber})`} className={field} />
                </label>
                <label className="block text-xs text-ink-soft">
                  Manufactured
                  <input name={`mfg_${l.lineId}`} type="date" defaultValue={l.mfgDate} className={field} />
                </label>
                <label className="block text-xs text-ink-soft">
                  Expiry
                  <input name={`exp_${l.lineId}`} type="date" defaultValue={l.expiryDate} className={field} />
                </label>
              </div>
            )}
            {l.mode === "serial" && (
              <label className="mt-2 block text-xs text-ink-soft">
                Serial numbers — one per line ({l.quantity} required; a scanner can type straight into this box)
                <textarea id={`rcv-${l.productId}`} name={`serials_${l.lineId}`} rows={Math.min(6, Math.max(2, l.quantity))} defaultValue={l.serials} className={`${field} h-auto py-2 font-mono`} />
              </label>
            )}
            {l.mode === "none" && <span id={`rcv-${l.productId}`} tabIndex={-1} className="mt-1 block text-xs text-ink-mute outline-none focus:text-ink">No batch or serial tracking.</span>}
          </div>
        ))}
      </div>
      <div className="mt-4">
        <ReceiveSubmit />
      </div>
    </form>
  );
}
