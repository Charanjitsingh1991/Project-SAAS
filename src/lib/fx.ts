/**
 * Multi-currency helpers (pure, client-safe, no DB).
 *
 * Model: the workspace currency is the base (functional) currency. A document keeps its amounts in the document
 * currency and an exchange rate meaning "1 unit of document currency = `rate` units of base currency". The ledger
 * always posts in base minor units, converted at the document's rate. A payment/bill settlement carries its own rate;
 * the difference against the carrying amount is a realized FX gain (+) or loss (−). Period-end revaluation of open
 * foreign balances posts unrealized FX that auto-reverses the next day, so settlements always clear the original
 * carrying amount.
 */
import { minorDigits } from "./money";

export const FX_CURRENCIES = [
  { code: "INR", name: "Indian rupee" },
  { code: "AED", name: "UAE dirham" },
  { code: "USD", name: "US dollar" },
  { code: "EUR", name: "Euro" },
  { code: "GBP", name: "Pound sterling" },
  { code: "SAR", name: "Saudi riyal" },
  { code: "QAR", name: "Qatari riyal" },
  { code: "OMR", name: "Omani rial" },
  { code: "KWD", name: "Kuwaiti dinar" },
  { code: "BHD", name: "Bahraini dinar" },
  { code: "SGD", name: "Singapore dollar" },
  { code: "AUD", name: "Australian dollar" },
  { code: "CAD", name: "Canadian dollar" },
  { code: "JPY", name: "Japanese yen" },
] as const;

export const CURRENCY_CODES: readonly string[] = FX_CURRENCIES.map((c) => c.code);

export function isSupportedCurrency(code: string | null | undefined): code is string {
  return !!code && CURRENCY_CODES.includes(code);
}

/** Options for a currency picker: "USD — US dollar". */
export const CURRENCY_OPTIONS = FX_CURRENCIES.map((c) => ({ value: c.code, label: `${c.code} — ${c.name}` }));

/** Round half away from zero after shaving binary-float noise (1.005 → 1.01, −2.5 → −3). */
export function roundHalfAway(x: number) {
  const r = Math.round(Number(Math.abs(x).toPrecision(15)));
  return x < 0 ? -r : r;
}

/** Document currency stored on a row: null/empty means the workspace base currency. */
export function docCurrencyOf(stored: string | null | undefined, base: string) {
  return stored || base;
}

export const isForeign = (docCurrency: string | null | undefined, base: string) => !!docCurrency && docCurrency !== base;

/** Convert minor units between currencies at `rate` (1 unit of `from` = `rate` units of `to`). */
export function convertMinor(minor: number, from: string, to: string, rate: number) {
  if (from === to) return minor;
  return roundHalfAway(minor * rate * 10 ** (minorDigits(to) - minorDigits(from)));
}

/** Parse a user-entered exchange rate; null when not a positive, sane number. Rates keep up to 8 decimals. */
export function parseRate(v: string | number | null | undefined) {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[,\s]/g, ""));
  if (!Number.isFinite(n) || n <= 0 || n > 1e9) return null;
  return Math.round(n * 1e8) / 1e8;
}

/** "83.5" / "0.272294" — trims trailing zeros, at most 6 decimals shown. */
export function formatRate(rate: number) {
  return String(Number(rate.toFixed(6)));
}

/* ───────────── Document amounts in base ───────────── */

export type DocAmounts = { subtotal: number; taxTotal: number; total: number };

/** Base-currency subtotal/tax/total of a document. Each is converted once; the total is their sum so the journal balances. */
export function baseAmounts(doc: { subtotal: number; taxTotal: number }, docCurrency: string, base: string, rate: number): DocAmounts {
  const subtotal = convertMinor(doc.subtotal, docCurrency, base, rate);
  const taxTotal = convertMinor(doc.taxTotal, docCurrency, base, rate);
  return { subtotal, taxTotal, total: subtotal + taxTotal };
}

/** Amounts of a stored document in base: explicit base columns when set, else the document amounts themselves. */
export function storedBase(row: { subtotal: number; taxTotal: number; total: number; baseSubtotal?: number | null; baseTaxTotal?: number | null; baseTotal?: number | null }): DocAmounts {
  return {
    subtotal: row.baseSubtotal ?? row.subtotal,
    taxTotal: row.baseTaxTotal ?? row.taxTotal,
    total: row.baseTotal ?? row.total,
  };
}

/**
 * Per-line base amounts for tax returns: every line is converted, then the rounding residue is moved onto the
 * largest line so that the lines add up to the document's base subtotal and tax (which is what the ledger holds).
 */
export function baseLines<T extends { amount: number; taxAmount: number }>(lines: T[], docCurrency: string, base: string, rate: number, target: { subtotal: number; taxTotal: number }) {
  if (docCurrency === base) return lines;
  const out = lines.map((l) => ({ ...l, amount: convertMinor(l.amount, docCurrency, base, rate), taxAmount: convertMinor(l.taxAmount, docCurrency, base, rate) }));
  if (!out.length) return out;
  let big = 0;
  out.forEach((l, i) => {
    if (l.amount > out[big].amount) big = i;
  });
  out[big].amount += target.subtotal - out.reduce((s, l) => s + l.amount, 0);
  let bigTax = 0;
  out.forEach((l, i) => {
    if (l.taxAmount > out[bigTax].taxAmount) bigTax = i;
  });
  out[bigTax].taxAmount += target.taxTotal - out.reduce((s, l) => s + l.taxAmount, 0);
  return out;
}

/* ───────────── Journal planning ───────────── */

export type PlannedLine = { key: string; debit?: number; credit?: number };

/** Realized FX line: positive `fx` is a gain (credit), negative a loss (debit). */
export function fxLine(fx: number, kind: "realized" | "unrealized" = "realized"): PlannedLine[] {
  if (fx === 0) return [];
  const gain = kind === "realized" ? "fx_gain" : "fx_unrealized_gain";
  const loss = kind === "realized" ? "fx_loss" : "fx_unrealized_loss";
  return fx > 0 ? [{ key: gain, credit: fx }] : [{ key: loss, debit: -fx }];
}

export function planInvoice(base: DocAmounts): PlannedLine[] {
  return [
    { key: "ar", debit: base.total },
    { key: "sales", credit: base.subtotal },
    { key: "gst_out", credit: base.taxTotal },
  ];
}

export function planCreditNote(base: DocAmounts, arResidue = 0): PlannedLine[] {
  return [
    { key: "sales_returns", debit: base.subtotal },
    { key: "gst_out", debit: base.taxTotal },
    { key: "ar", credit: base.total + arResidue },
    // A final credit note that settles the invoice also clears the rounding left on the receivable.
    ...(arResidue === 0 ? [] : fxLine(-arResidue)),
  ];
}

export type Collection = { arCleared: number; bankBase: number; fx: number; lines: PlannedLine[] };

/**
 * Customer payment in the invoice's currency. AR is cleared at the invoice's carrying rate (the whole remaining
 * carrying amount when the payment settles the invoice), the bank receives the amount at the payment rate and the
 * difference is realized FX.
 */
export function planCollection(p: {
  amount: number;
  docBalance: number;
  arBalanceBase: number;
  invoiceRate: number;
  paymentRate: number;
  docCurrency: string;
  base: string;
}): Collection {
  const arCleared = p.amount >= p.docBalance ? p.arBalanceBase : Math.min(convertMinor(p.amount, p.docCurrency, p.base, p.invoiceRate), p.arBalanceBase);
  const bankBase = convertMinor(p.amount, p.docCurrency, p.base, p.paymentRate);
  const fx = bankBase - arCleared;
  return { arCleared, bankBase, fx, lines: [{ key: "bank", debit: bankBase }, { key: "ar", credit: arCleared }, ...fxLine(fx)] };
}

/** Refund of a customer's credit balance: Dr AR (at the carrying rate) / Cr bank (at the refund-date rate). */
export function planRefund(p: {
  amount: number;
  docCredit: number;
  arCreditBase: number;
  invoiceRate: number;
  refundRate: number;
  docCurrency: string;
  base: string;
}): Collection {
  const arCleared = p.amount >= p.docCredit ? p.arCreditBase : Math.min(convertMinor(p.amount, p.docCurrency, p.base, p.invoiceRate), p.arCreditBase);
  const bankBase = convertMinor(p.amount, p.docCurrency, p.base, p.refundRate);
  const fx = arCleared - bankBase;
  return { arCleared, bankBase, fx, lines: [{ key: "ar", debit: arCleared }, { key: "bank", credit: bankBase }, ...fxLine(fx)] };
}

export type BillPayment = { bankBase: number; fx: number; lines: PlannedLine[] };

/** Paying a foreign bill: Dr AP at the carrying amount / Cr bank at the payment rate; paying less base than owed is a gain. */
export function planBillPayment(p: { total: number; carryingBase: number; payRate: number; docCurrency: string; base: string }): BillPayment {
  const bankBase = convertMinor(p.total, p.docCurrency, p.base, p.payRate);
  const fx = p.carryingBase - bankBase;
  return { bankBase, fx, lines: [{ key: "ap", debit: p.carryingBase }, { key: "bank", credit: bankBase }, ...fxLine(fx)] };
}

/* ───────────── Period-end revaluation ───────────── */

export type OpenItem = {
  kind: "ar" | "ap";
  id: number;
  number: string;
  currency: string;
  /** Open amount in document currency. */
  docBalance: number;
  /** Current carrying amount in base. */
  carryingBase: number;
};

export type RevalRow = OpenItem & { rate: number; revaluedBase: number; adjustment: number };

export type Revaluation = {
  rows: RevalRow[];
  arAdjustment: number;
  apAdjustment: number;
  /** Net unrealized gain (+) / loss (−) to P&L. */
  netGainLoss: number;
  lines: PlannedLine[];
};

/** Revalue open foreign receivables/payables at the entered closing rates (items without a rate are skipped). */
export function planRevaluation(items: OpenItem[], rates: Record<string, number>, base: string): Revaluation {
  const rows: RevalRow[] = [];
  for (const it of items) {
    const rate = rates[it.currency];
    if (!rate || it.currency === base || it.docBalance === 0) continue;
    const revaluedBase = convertMinor(it.docBalance, it.currency, base, rate);
    rows.push({ ...it, rate, revaluedBase, adjustment: revaluedBase - it.carryingBase });
  }
  const arAdjustment = rows.filter((r) => r.kind === "ar").reduce((s, r) => s + r.adjustment, 0);
  const apAdjustment = rows.filter((r) => r.kind === "ap").reduce((s, r) => s + r.adjustment, 0);
  const netGainLoss = arAdjustment - apAdjustment;
  const lines: PlannedLine[] = [
    ...(arAdjustment > 0 ? [{ key: "ar", debit: arAdjustment }] : arAdjustment < 0 ? [{ key: "ar", credit: -arAdjustment }] : []),
    ...(apAdjustment > 0 ? [{ key: "ap", credit: apAdjustment }] : apAdjustment < 0 ? [{ key: "ap", debit: -apAdjustment }] : []),
    ...fxLine(netGainLoss, "unrealized"),
  ];
  return { rows, arAdjustment, apAdjustment, netGainLoss, lines };
}

/** Validate a document's currency/rate against the workspace base. Base-currency documents are stored as null / rate 1. */
export function normalizeDocFx(base: string, currency: string | null | undefined, rate: number | string | null | undefined): { currency: string | null; rate: number } | { error: string } {
  if (!currency || currency === base) return { currency: null, rate: 1 };
  if (!isSupportedCurrency(currency)) return { error: `${currency} isn't a supported currency.` };
  const r = parseRate(rate);
  if (!r) return { error: `Enter the exchange rate to ${base}.` };
  return { currency, rate: r };
}

/** Sum of debits and credits of planned lines (used to assert a plan balances). */
export function planTotals(lines: PlannedLine[]) {
  return { debit: lines.reduce((s, l) => s + (l.debit ?? 0), 0), credit: lines.reduce((s, l) => s + (l.credit ?? 0), 0) };
}
