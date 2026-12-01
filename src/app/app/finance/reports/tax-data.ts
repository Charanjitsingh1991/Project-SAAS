import "server-only";
import { and, eq, gte, inArray, lte } from "drizzle-orm";
import { db, schema } from "@/db";
import { baseLines } from "@/lib/fx";
import type { ReturnDoc, TaxReturnInput } from "@/lib/tax-return";

type LineRow = { parent: number; taxCode: string | null; taxRate: number; amount: number; taxAmount: number };

function group(rows: LineRow[]) {
  const m = new Map<number, ReturnDoc["lines"]>();
  for (const r of rows) {
    const list = m.get(r.parent) ?? [];
    list.push({ taxCode: r.taxCode, taxRate: r.taxRate, amount: r.amount, taxAmount: r.taxAmount });
    m.set(r.parent, list);
  }
  return m;
}

/**
 * Sent/partial/paid invoices issued in the period, credit notes dated in the period, and expenses/bills dated in the
 * period. Tax returns are always in the workspace (base) currency: foreign documents are converted at their own rate.
 */
export async function loadTaxReturnInput(orgId: number, orgRegion: string | null, from: string, to: string, baseCurrency: string) {
  const [invs, notes, expenses] = await Promise.all([
    db
      .select({
        id: schema.invoices.id,
        placeOfSupply: schema.invoices.placeOfSupply,
        currency: schema.invoices.currency,
        rate: schema.invoices.exchangeRate,
        baseSubtotal: schema.invoices.baseSubtotal,
        baseTaxTotal: schema.invoices.baseTaxTotal,
      })
      .from(schema.invoices)
      .where(and(eq(schema.invoices.orgId, orgId), inArray(schema.invoices.status, ["sent", "partial", "paid"]), gte(schema.invoices.issueDate, from), lte(schema.invoices.issueDate, to))),
    db
      .select({
        id: schema.creditNotes.id,
        placeOfSupply: schema.invoices.placeOfSupply,
        currency: schema.creditNotes.currency,
        rate: schema.creditNotes.exchangeRate,
        baseSubtotal: schema.creditNotes.baseSubtotal,
        baseTaxTotal: schema.creditNotes.baseTaxTotal,
      })
      .from(schema.creditNotes)
      .innerJoin(schema.invoices, eq(schema.creditNotes.invoiceId, schema.invoices.id))
      .where(and(eq(schema.creditNotes.orgId, orgId), gte(schema.creditNotes.date, from), lte(schema.creditNotes.date, to))),
    db
      .select({
        amount: schema.expenses.amount,
        taxAmount: schema.expenses.taxAmount,
        baseAmount: schema.expenses.baseAmount,
        baseTaxAmount: schema.expenses.baseTaxAmount,
      })
      .from(schema.expenses)
      .where(and(eq(schema.expenses.orgId, orgId), gte(schema.expenses.date, from), lte(schema.expenses.date, to))),
  ]);
  const [invLines, noteLines] = await Promise.all([
    invs.length
      ? db
          .select({ parent: schema.invoiceLines.invoiceId, taxCode: schema.invoiceLines.taxCode, taxRate: schema.invoiceLines.taxRate, amount: schema.invoiceLines.amount, taxAmount: schema.invoiceLines.taxAmount })
          .from(schema.invoiceLines)
          .where(inArray(schema.invoiceLines.invoiceId, invs.map((i) => i.id)))
      : Promise.resolve([]),
    notes.length
      ? db
          .select({ parent: schema.creditNoteLines.creditNoteId, taxCode: schema.creditNoteLines.taxCode, taxRate: schema.creditNoteLines.taxRate, amount: schema.creditNoteLines.amount, taxAmount: schema.creditNoteLines.taxAmount })
          .from(schema.creditNoteLines)
          .where(inArray(schema.creditNoteLines.creditNoteId, notes.map((n) => n.id)))
      : Promise.resolve([]),
  ]);
  const il = group(invLines);
  const nl = group(noteLines);
  const toBase = (d: { id: number; placeOfSupply: string | null; currency: string | null; rate: number; baseSubtotal: number | null; baseTaxTotal: number | null }, lines: ReturnDoc["lines"]): ReturnDoc => {
    if (!d.currency) return { placeOfSupply: d.placeOfSupply, lines };
    const target = { subtotal: d.baseSubtotal ?? 0, taxTotal: d.baseTaxTotal ?? 0 };
    return { placeOfSupply: d.placeOfSupply, lines: baseLines(lines, d.currency, baseCurrency, d.rate, target) };
  };
  const input: TaxReturnInput = {
    orgRegion,
    invoices: invs.map((i) => toBase(i, il.get(i.id) ?? [])),
    creditNotes: notes.map((n) => toBase(n, nl.get(n.id) ?? [])),
    expenses: expenses.map((e) => ({ amount: e.baseAmount ?? e.amount, taxAmount: e.baseTaxAmount ?? e.taxAmount })),
  };
  return { input, counts: { invoices: invs.length, creditNotes: notes.length, expenses: expenses.length } };
}
