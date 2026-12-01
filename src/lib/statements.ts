import { AGING_BUCKETS, agingBucket, type AgingBucket } from "./finance-utils";
import { daysBetween } from "./format";

/*
 * Foreign-currency documents: `total`/`amount` are in the document currency; the optional base fields are the
 * workspace-currency amounts that sit in the ledger (receivable carrying amount). Statement balances and aging are in
 * base so they tie to the ledger; every row also keeps its document-currency amount.
 */
export type StmtInvoice = { id: number; number: string; issueDate: string; dueDate: string; status: string; total: number; currency?: string | null; exchangeRate?: number | null; baseTotal?: number | null };
export type StmtPayment = { id: number; invoiceId: number; date: string; amount: number; reference?: string | null; exchangeRate?: number | null; arBase?: number | null };
export type StmtCreditNote = { id: number; invoiceId: number; number: string; date: string; total: number; arBase?: number | null; baseTotal?: number | null };

export type StmtKind = "invoice" | "payment" | "refund" | "credit_note";
export type StmtRow = {
  date: string;
  kind: StmtKind;
  ref: string;
  description: string;
  /** Increases the customer's balance (invoices, refunds paid out). Base currency. */
  debit: number;
  /** Decreases the balance (payments received, credit notes). Base currency. */
  credit: number;
  balance: number;
  /** Document currency of the row when it is foreign (null = base) and the row's amount in it (always positive). */
  currency: string | null;
  docAmount: number;
  /** Exchange rate of the document/payment for foreign rows. */
  rate: number | null;
};

export type Statement = {
  openingBalance: number;
  rows: StmtRow[];
  totalDebit: number;
  totalCredit: number;
  closingBalance: number;
  aging: Record<AgingBucket, number>;
  agingTotal: number;
  /** Closing balance in each foreign document currency (what the customer owes in that currency). */
  docBalances: Record<string, number>;
};

const KIND_ORDER: Record<StmtKind, number> = { invoice: 0, refund: 1, payment: 2, credit_note: 3 };
const isLive = (status: string) => status !== "draft" && status !== "void";

/**
 * Statement of account for one customer. Drafts and voided invoices (and their
 * payments/credit notes) are excluded. Refunds are negative payments.
 */
export function buildStatement(
  input: { invoices: StmtInvoice[]; payments: StmtPayment[]; creditNotes: StmtCreditNote[] },
  from: string,
  to: string,
): Statement {
  const live = new Map(input.invoices.filter((i) => isLive(i.status)).map((i) => [i.id, i]));
  type Ev = Omit<StmtRow, "balance"> & { id: number };
  const events: Ev[] = [];
  for (const i of live.values()) {
    events.push({
      id: i.id,
      date: i.issueDate,
      kind: "invoice",
      ref: i.number,
      description: `Invoice, due ${i.dueDate}`,
      debit: i.baseTotal ?? i.total,
      credit: 0,
      currency: i.currency ?? null,
      docAmount: i.total,
      rate: i.currency ? (i.exchangeRate ?? null) : null,
    });
  }
  for (const p of input.payments) {
    const inv = live.get(p.invoiceId);
    if (!inv || p.amount === 0) continue;
    const refund = p.amount < 0;
    const base = Math.abs(p.arBase ?? p.amount);
    events.push({
      id: p.id,
      date: p.date,
      kind: refund ? "refund" : "payment",
      ref: p.reference || inv.number,
      description: `${refund ? "Refund" : "Payment"} for ${inv.number}`,
      debit: refund ? base : 0,
      credit: refund ? 0 : base,
      currency: inv.currency ?? null,
      docAmount: Math.abs(p.amount),
      rate: inv.currency ? (p.exchangeRate ?? inv.exchangeRate ?? null) : null,
    });
  }
  for (const c of input.creditNotes) {
    const inv = live.get(c.invoiceId);
    if (!inv) continue;
    events.push({
      id: c.id,
      date: c.date,
      kind: "credit_note",
      ref: c.number,
      description: `Credit note for ${inv.number}`,
      debit: 0,
      credit: c.arBase ?? c.baseTotal ?? c.total,
      currency: inv.currency ?? null,
      docAmount: c.total,
      rate: inv.currency ? (inv.exchangeRate ?? null) : null,
    });
  }
  events.sort((a, b) => a.date.localeCompare(b.date) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.id - b.id);

  let openingBalance = 0;
  for (const e of events) if (e.date < from) openingBalance += e.debit - e.credit;

  let balance = openingBalance;
  let totalDebit = 0;
  let totalCredit = 0;
  const rows: StmtRow[] = [];
  const docBalances: Record<string, number> = {};
  for (const e of events) {
    if (e.date <= to && e.currency) {
      const sign = e.kind === "invoice" || e.kind === "refund" ? 1 : -1;
      docBalances[e.currency] = (docBalances[e.currency] ?? 0) + sign * e.docAmount;
    }
    if (e.date < from || e.date > to) continue;
    balance += e.debit - e.credit;
    totalDebit += e.debit;
    totalCredit += e.credit;
    rows.push({ date: e.date, kind: e.kind, ref: e.ref, description: e.description, debit: e.debit, credit: e.credit, balance, currency: e.currency, docAmount: e.docAmount, rate: e.rate });
  }

  const aging: Record<AgingBucket, number> = { current: 0, "1-30": 0, "31-60": 0, "61-90": 0, "90+": 0 };
  for (const i of live.values()) {
    if (i.issueDate > to) continue;
    const pays = input.payments.filter((p) => p.invoiceId === i.id && p.date <= to);
    const notes = input.creditNotes.filter((c) => c.invoiceId === i.id && c.date <= to);
    const docDue = i.total - pays.reduce((s, p) => s + p.amount, 0) - notes.reduce((s, c) => s + c.total, 0);
    if (docDue <= 0) continue;
    const baseDue = (i.baseTotal ?? i.total) - pays.reduce((s, p) => s + (p.arBase ?? p.amount), 0) - notes.reduce((s, c) => s + (c.arBase ?? c.baseTotal ?? c.total), 0);
    aging[agingBucket(daysBetween(i.dueDate, to))] += baseDue;
  }
  const agingTotal = AGING_BUCKETS.reduce((s, b) => s + aging[b], 0);

  return { openingBalance, rows, totalDebit, totalCredit, closingBalance: balance, aging, agingTotal, docBalances };
}
