"use client";

import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";

export type BomEditorProduct = { id: number; name: string; sku: string; unit: string };
export type BomEditorLine = { componentId: number; quantity: number; scrapPct: number };

type Row = { key: number; componentId: string; quantity: string; scrapPct: string };

const cell = "h-9 w-full rounded-lg border border-line bg-paper/60 px-2 text-sm outline-none focus:border-ink focus:bg-card";

/** Component rows for a BOM; serialises to a hidden JSON input (`lines`). */
export function BomLinesEditor({ products, initial, error }: { products: BomEditorProduct[]; initial?: BomEditorLine[]; error?: string }) {
  const seed = initial?.length ? initial : [{ componentId: 0, quantity: 1, scrapPct: 0 }];
  const [counter, setCounter] = useState(seed.length);
  const [rows, setRows] = useState<Row[]>(() => seed.map((l, i) => ({ key: i, componentId: l.componentId ? String(l.componentId) : "", quantity: String(l.quantity), scrapPct: String(l.scrapPct) })));
  const patch = (key: number, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)));
  const unitOf = (id: string) => products.find((p) => String(p.id) === id)?.unit ?? "";

  const json = JSON.stringify(
    rows.map((r) => ({
      componentId: r.componentId ? Number(r.componentId) : null,
      quantity: Number(r.quantity),
      scrapPct: Number(r.scrapPct || 0),
    })),
  );

  return (
    <div>
      <input type="hidden" name="lines" value={json} />
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-sm">
          <thead>
            <tr className="text-left font-mono text-[11px] tracking-widest text-ink-mute uppercase">
              <th className="pb-2 pr-2 font-normal">Component</th>
              <th className="w-32 pb-2 pr-2 font-normal">Qty per run</th>
              <th className="w-28 pb-2 pr-2 font-normal">Scrap %</th>
              <th className="w-8 pb-2" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className="align-top">
                <td className="pr-2 pb-2">
                  <select aria-label="Component" value={r.componentId} onChange={(e) => patch(r.key, { componentId: e.target.value })} className={cell}>
                    <option value="">Select component…</option>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.sku})
                      </option>
                    ))}
                  </select>
                </td>
                <td className="pr-2 pb-2">
                  <div className="flex items-center gap-1.5">
                    <input aria-label="Quantity" inputMode="decimal" value={r.quantity} onChange={(e) => patch(r.key, { quantity: e.target.value })} className={cell} />
                    <span className="w-8 text-xs text-ink-mute">{unitOf(r.componentId)}</span>
                  </div>
                </td>
                <td className="pr-2 pb-2">
                  <input aria-label="Scrap percent" inputMode="decimal" value={r.scrapPct} onChange={(e) => patch(r.key, { scrapPct: e.target.value })} className={cell} />
                </td>
                <td className="pb-2">
                  <button type="button" aria-label="Remove component" disabled={rows.length === 1} onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} className="grid size-9 place-items-center rounded-lg text-ink-mute hover:text-signal disabled:opacity-30">
                    <Trash2 className="size-4" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button
        type="button"
        onClick={() => {
          setRows((rs) => [...rs, { key: counter, componentId: "", quantity: "1", scrapPct: "0" }]);
          setCounter((c) => c + 1);
        }}
        className="mt-1 inline-flex items-center gap-1.5 text-sm text-ink-soft hover:text-ink"
      >
        <Plus className="size-4" /> Add component
      </button>
      {error && <p className="mt-2 text-xs text-signal">{error}</p>}
    </div>
  );
}
