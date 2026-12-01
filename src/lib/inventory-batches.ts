/** Pure batch / serial helpers (no I/O) — allocation order, serial validation and expiry classification. */

export type BatchLot = {
  batchId: number;
  batchNo?: string;
  expiryDate: string | null;
  receivedAt: number;
  quantity: number;
};
export type BatchAllocation = { batchId: number; quantity: number };

const EPS = 1e-9;
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** First-expiry-first-out; batches without an expiry go last, ties broken by oldest receipt then id. */
export function fefoOrder<T extends Pick<BatchLot, "batchId" | "expiryDate" | "receivedAt">>(lots: T[]) {
  return [...lots].sort((a, b) => {
    if (a.expiryDate !== b.expiryDate) {
      if (a.expiryDate === null) return 1;
      if (b.expiryDate === null) return -1;
      return a.expiryDate < b.expiryDate ? -1 : 1;
    }
    return a.receivedAt - b.receivedAt || a.batchId - b.batchId;
  });
}

/**
 * Take `need` units from the lots in FEFO order. `skipExpired` leaves already-expired lots untouched
 * (used for sales); whatever the lots can't cover is returned as `shortfall`.
 */
export function allocateFefo(lots: BatchLot[], need: number, opts: { today?: string; skipExpired?: boolean } = {}) {
  const allocations: BatchAllocation[] = [];
  let left = need;
  for (const lot of fefoOrder(lots)) {
    if (left <= EPS) break;
    if (lot.quantity <= EPS) continue;
    if (opts.skipExpired && opts.today && lot.expiryDate && lot.expiryDate < opts.today) continue;
    const take = round6(Math.min(lot.quantity, left));
    allocations.push({ batchId: lot.batchId, quantity: take });
    left = round6(left - take);
  }
  return { allocations, shortfall: left > EPS ? left : 0 };
}

/** Validate a manual batch selection against what is actually on hand; the picks must cover `need` exactly. */
export function applyManualPicks(lots: BatchLot[], picks: BatchAllocation[], need: number): { allocations: BatchAllocation[]; error?: string } {
  const byId = new Map(lots.map((l) => [l.batchId, l]));
  const merged = new Map<number, number>();
  for (const p of picks) {
    if (!(p.quantity > 0)) return { allocations: [], error: "Pick quantities must be above zero." };
    merged.set(p.batchId, round6((merged.get(p.batchId) ?? 0) + p.quantity));
  }
  let total = 0;
  for (const [batchId, qty] of merged) {
    const lot = byId.get(batchId);
    if (!lot)
      return {
        allocations: [],
        error: "A selected batch has no stock in this warehouse.",
      };
    if (qty > lot.quantity + EPS)
      return {
        allocations: [],
        error: `Only ${lot.quantity} available in batch ${lot.batchNo ?? lot.batchId}.`,
      };
    total = round6(total + qty);
  }
  if (Math.abs(total - need) > EPS)
    return {
      allocations: [],
      error: `Selected batches cover ${total} but ${need} is needed.`,
    };
  return {
    allocations: [...merged].map(([batchId, quantity]) => ({
      batchId,
      quantity,
    })),
  };
}

export type SerialUnit = {
  serialId: number;
  serialNo: string;
  receivedAt: number;
};

/** Oldest-received serials first. */
export function allocateSerialsFifo(units: SerialUnit[], count: number) {
  const sorted = [...units].sort((a, b) => a.receivedAt - b.receivedAt || a.serialId - b.serialId);
  const picked = sorted.slice(0, Math.max(0, count));
  return { picked, shortfall: Math.max(0, count - picked.length) };
}

/** Split pasted/scanned serials on newlines, commas and semicolons; trims and drops blanks. */
export function parseSerialList(input: string | string[] | null | undefined): string[] {
  const parts = Array.isArray(input) ? input : String(input ?? "").split(/[\n\r,;]+/);
  return parts.map((s) => s.trim()).filter(Boolean);
}

/** Returns a user-facing problem with a serial list, or null when it is exactly `expected` unique serials. */
export function serialListError(serials: string[], expected: number): string | null {
  if (!Number.isInteger(expected) || expected <= 0) return "Serial-tracked products need a whole-number quantity.";
  if (serials.length !== expected) return `Enter exactly ${expected} serial number${expected === 1 ? "" : "s"} (got ${serials.length}).`;
  const seen = new Set<string>();
  for (const s of serials) {
    if (s.length > 80) return `Serial "${s.slice(0, 20)}…" is too long.`;
    const k = s.toLowerCase();
    if (seen.has(k)) return `Serial "${s}" is listed twice.`;
    seen.add(k);
  }
  return null;
}

/** Whole days from `from` to `to` (YYYY-MM-DD). */
export function daysUntil(to: string, from: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export type ExpiryStatus = "none" | "ok" | "expiring" | "expired";

export function expiryStatus(expiryDate: string | null | undefined, today: string, withinDays = 30): ExpiryStatus {
  if (!expiryDate) return "none";
  const d = daysUntil(expiryDate, today);
  if (d < 0) return "expired";
  return d <= withinDays ? "expiring" : "ok";
}

/** Auto-generated batch number when a receipt doesn't name one, e.g. "PO-0004" or "ADJ-20261201". */
export function autoBatchNo(kind: string, reference: string | null | undefined, today: string) {
  const ref = (reference ?? "").trim();
  if (ref && /^[\w./-]{1,40}$/.test(ref) && kind !== "adjustment" && kind !== "opening") return ref;
  const ymd = today.replace(/-/g, "");
  if (kind === "opening") return `OPEN-${ymd}`;
  if (kind === "adjustment") return `ADJ-${ymd}`;
  if (kind === "sale_return") return `RET-${ymd}`;
  return `LOT-${ymd}`;
}
