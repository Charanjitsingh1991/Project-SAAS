"use client";

import { ScanLine } from "lucide-react";
import { useRef, useState } from "react";

export type ScanItem = { id: number; name: string; codes: string[] };

/**
 * Keyboard-wedge barcode input: scanners type the code and press Enter. A match focuses (and, with `increment`,
 * adds one to) the field with id `${targetPrefix}${id}`; the input clears for the next scan.
 */
export function ScanField({ items, targetPrefix, increment = false, label = "Scan barcode or SKU" }: { items: ScanItem[]; targetPrefix: string; increment?: boolean; label?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  function onScan(code: string) {
    const c = code.trim().toLowerCase();
    if (!c) return;
    const item = items.find((i) => i.codes.some((x) => x.toLowerCase() === c));
    if (!item) {
      setMsg({ ok: false, text: `No product with code “${code.trim()}”.` });
      return;
    }
    const el = document.getElementById(`${targetPrefix}${item.id}`) as HTMLInputElement | HTMLTextAreaElement | null;
    if (!el) {
      setMsg({ ok: false, text: `${item.name} isn't on this page.` });
      return;
    }
    if (increment && "value" in el) el.value = String((Number(String(el.value).replace(/,/g, "")) || 0) + 1);
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.focus();
    setMsg({ ok: true, text: increment ? `${item.name}: counted ${el.value}` : `Found ${item.name}` });
  }

  return (
    <div className="mb-4">
      <label className="flex items-center gap-2 rounded-full border border-line bg-paper/60 px-4 focus-within:border-ink">
        <ScanLine className="size-4 text-ink-mute" aria-hidden />
        <input
          ref={ref}
          type="text"
          autoComplete="off"
          aria-label={label}
          placeholder={label}
          className="h-10 w-full bg-transparent text-sm outline-none"
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            onScan(e.currentTarget.value);
            e.currentTarget.value = "";
            ref.current?.focus();
          }}
        />
      </label>
      {msg && (
        <p role="status" className={`mt-1.5 px-2 text-xs ${msg.ok ? "text-ink-soft" : "text-signal"}`}>
          {msg.text}
        </p>
      )}
    </div>
  );
}
