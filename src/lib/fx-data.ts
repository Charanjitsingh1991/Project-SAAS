import "server-only";
import { and, desc, eq, gt, gte, inArray, isNotNull, lte, or } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Ctx } from "./activity";
import { addDaysYmd } from "./format";
import { planRevaluation, type OpenItem, type Revaluation } from "./fx";
import { mirrorEntries, postJournal } from "./ledger";

/** Remember the rate used for a currency so the next document is pre-filled with it. */
export async function recordRate(orgId: number, currency: string, rate: number, date: string, source: (typeof schema.fxRates.$inferInsert)["source"]) {
  const [last] = await db
    .select()
    .from(schema.fxRates)
    .where(and(eq(schema.fxRates.orgId, orgId), eq(schema.fxRates.currency, currency)))
    .orderBy(desc(schema.fxRates.id))
    .limit(1);
  if (last && last.rate === rate && last.date === date) return;
  await db.insert(schema.fxRates).values({ orgId, currency, rate, date, source });
}

/** Most recent rate per currency used in the workspace. */
export async function lastRates(orgId: number) {
  const rows = await db.select().from(schema.fxRates).where(eq(schema.fxRates.orgId, orgId)).orderBy(desc(schema.fxRates.id)).limit(1000);
  const out: Record<string, { rate: number; date: string }> = {};
  for (const r of rows) if (!out[r.currency]) out[r.currency] = { rate: r.rate, date: r.date };
  return out;
}

/** Rate history of the workspace, newest first. */
export async function rateHistory(orgId: number, limit = 40) {
  return db.select().from(schema.fxRates).where(eq(schema.fxRates.orgId, orgId)).orderBy(desc(schema.fxRates.id)).limit(limit);
}

type InvRow = typeof schema.invoices.$inferSelect;

/** Doc-currency balance and base carrying amount of a foreign invoice's receivable (optionally as at a date). */
export async function receivableBalance(orgId: number, inv: Pick<InvRow, "id" | "total" | "baseTotal">, asOf?: string) {
  const [pays, notes] = await Promise.all([
    db.select().from(schema.payments).where(and(eq(schema.payments.orgId, orgId), eq(schema.payments.invoiceId, inv.id))),
    db.select().from(schema.creditNotes).where(and(eq(schema.creditNotes.orgId, orgId), eq(schema.creditNotes.invoiceId, inv.id))),
  ]);
  const livePays = asOf ? pays.filter((p) => p.date <= asOf) : pays;
  const liveNotes = asOf ? notes.filter((n) => n.date <= asOf) : notes;
  const docBalance = inv.total - livePays.reduce((s, p) => s + p.amount, 0) - liveNotes.reduce((s, n) => s + n.total, 0);
  const arBase =
    (inv.baseTotal ?? inv.total) -
    livePays.reduce((s, p) => s + (p.arBase ?? p.amount), 0) -
    liveNotes.reduce((s, n) => s + (n.arBase ?? n.baseTotal ?? n.total), 0);
  return { docBalance, arBase };
}

/** Open foreign receivables and payables as at a date, with their carrying amounts in base. */
export async function loadOpenItems(orgId: number, asOf: string): Promise<OpenItem[]> {
  const invs = await db
    .select()
    .from(schema.invoices)
    .where(and(eq(schema.invoices.orgId, orgId), inArray(schema.invoices.status, ["sent", "partial", "paid"]), lte(schema.invoices.issueDate, asOf), isNotNull(schema.invoices.currency)));
  const foreign = invs.filter((i) => i.currency);
  const items: OpenItem[] = [];
  if (foreign.length) {
    const ids = foreign.map((i) => i.id);
    const [pays, notes] = await Promise.all([
      db.select().from(schema.payments).where(and(eq(schema.payments.orgId, orgId), inArray(schema.payments.invoiceId, ids))),
      db.select().from(schema.creditNotes).where(and(eq(schema.creditNotes.orgId, orgId), inArray(schema.creditNotes.invoiceId, ids))),
    ]);
    for (const i of foreign) {
      const p = pays.filter((x) => x.invoiceId === i.id && x.date <= asOf);
      const n = notes.filter((x) => x.invoiceId === i.id && x.date <= asOf);
      const docBalance = i.total - p.reduce((s, x) => s + x.amount, 0) - n.reduce((s, x) => s + x.total, 0);
      if (docBalance <= 0) continue;
      const carryingBase = (i.baseTotal ?? i.total) - p.reduce((s, x) => s + (x.arBase ?? x.amount), 0) - n.reduce((s, x) => s + (x.arBase ?? x.baseTotal ?? x.total), 0);
      items.push({ kind: "ar", id: i.id, number: i.number, currency: i.currency!, docBalance, carryingBase });
    }
  }
  const bills = await db
    .select()
    .from(schema.expenses)
    .where(and(eq(schema.expenses.orgId, orgId), lte(schema.expenses.date, asOf), or(eq(schema.expenses.status, "unpaid"), gt(schema.expenses.paidDate, asOf))));
  for (const b of bills) {
    if (!b.currency) continue;
    items.push({ kind: "ap", id: b.id, number: b.description, currency: b.currency, docBalance: b.total, carryingBase: b.baseTotal ?? b.total });
  }
  return items;
}

export type RevalPreview = Revaluation & { currencies: string[] };

export async function previewRevaluation(orgId: number, base: string, asOf: string, rates: Record<string, number>): Promise<RevalPreview & { items: OpenItem[] }> {
  const items = await loadOpenItems(orgId, asOf);
  const plan = planRevaluation(items, rates, base);
  return { ...plan, items, currencies: [...new Set(items.map((i) => i.currency))].sort() };
}

/**
 * Post a period-end revaluation: unrealized FX on open foreign receivables/payables at the entered rates, dated `date`,
 * plus an automatic reversal on the next day so later settlements clear the original carrying amounts.
 */
export async function postRevaluation(ctx: Ctx, base: string, date: string, rates: Record<string, number>): Promise<{ error: string } | { id: number; netGainLoss: number }> {
  const [dup] = await db
    .select({ id: schema.fxRevaluations.id })
    .from(schema.fxRevaluations)
    .where(and(eq(schema.fxRevaluations.orgId, ctx.orgId), eq(schema.fxRevaluations.date, date), eq(schema.fxRevaluations.status, "posted")))
    .limit(1);
  if (dup) return { error: "A revaluation is already posted for this date. Undo it first to run it again." };
  const items = await loadOpenItems(ctx.orgId, date);
  const plan = planRevaluation(items, rates, base);
  if (!plan.rows.length) return { error: "There are no open foreign-currency receivables or payables with a rate entered." };
  if (!plan.lines.length) return { error: "The entered rates produce no adjustment." };

  const [rec] = await db
    .insert(schema.fxRevaluations)
    .values({
      orgId: ctx.orgId,
      date,
      rates: JSON.stringify(rates),
      arAdjustment: plan.arAdjustment,
      apAdjustment: plan.apAdjustment,
      netGainLoss: plan.netGainLoss,
      createdBy: ctx.userId,
    })
    .returning({ id: schema.fxRevaluations.id });
  const memo = `FX revaluation at ${date}`;
  const entry = await postJournal(ctx, { date, memo, sourceType: "fx_reval", sourceId: rec.id, lines: plan.lines });
  const reversal = await postJournal(ctx, {
    date: addDaysYmd(date, 1),
    memo: `${memo} (auto-reversal)`,
    sourceType: "fx_reval",
    sourceId: rec.id,
    lines: plan.lines.map((l) => ({ key: l.key, debit: l.credit, credit: l.debit })),
  });
  const ids = [entry, reversal].filter((x): x is number => x != null);
  if (entry) await db.update(schema.journalEntries).set({ reversed: true }).where(eq(schema.journalEntries.id, entry));
  await db.update(schema.fxRevaluations).set({ entryIds: JSON.stringify(ids) }).where(eq(schema.fxRevaluations.id, rec.id));
  for (const [cur, rate] of Object.entries(rates)) await recordRate(ctx.orgId, cur, rate, date, "revaluation");
  return { id: rec.id, netGainLoss: plan.netGainLoss };
}

/** Cancel a posted revaluation (both entries) so it can be run again with different rates. */
export async function undoRevaluation(ctx: Ctx, id: number): Promise<string | null> {
  const [rec] = await db
    .select()
    .from(schema.fxRevaluations)
    .where(and(eq(schema.fxRevaluations.id, id), eq(schema.fxRevaluations.orgId, ctx.orgId)))
    .limit(1);
  if (!rec) return "Revaluation not found.";
  if (rec.status === "undone") return "This revaluation was already undone.";
  const ids = (JSON.parse(rec.entryIds) as number[]).filter((n) => Number.isInteger(n));
  await mirrorEntries(ctx, ids, `Undo FX revaluation at ${rec.date}`, rec.id);
  await db.update(schema.fxRevaluations).set({ status: "undone" }).where(eq(schema.fxRevaluations.id, rec.id));
  return null;
}

export type FxSettlementRow = { kind: "receipt" | "bill"; date: string; ref: string; party: string; currency: string; docAmount: number; carryingRate: number; settledRate: number; fx: number };

/** Realized FX on settlements dated in [from, to] (payments and bill payments), newest first. */
export async function fxSettlements(orgId: number, from: string, to: string): Promise<FxSettlementRow[]> {
  const [pays, bills] = await Promise.all([
    db
      .select({ p: schema.payments, inv: schema.invoices })
      .from(schema.payments)
      .innerJoin(schema.invoices, eq(schema.payments.invoiceId, schema.invoices.id))
      .where(and(eq(schema.payments.orgId, orgId), isNotNull(schema.payments.fxDiff), gte(schema.payments.date, from), lte(schema.payments.date, to))),
    db
      .select({ e: schema.expenses, vendor: schema.vendors.name })
      .from(schema.expenses)
      .leftJoin(schema.vendors, eq(schema.expenses.vendorId, schema.vendors.id))
      .where(and(eq(schema.expenses.orgId, orgId), isNotNull(schema.expenses.fxDiff), gte(schema.expenses.paidDate, from), lte(schema.expenses.paidDate, to))),
  ]);
  const rows: FxSettlementRow[] = [
    ...pays.map(({ p, inv }) => ({
      kind: "receipt" as const,
      date: p.date,
      ref: inv.number,
      party: inv.customerName,
      currency: inv.currency ?? "",
      docAmount: p.amount,
      carryingRate: inv.exchangeRate,
      settledRate: p.exchangeRate ?? inv.exchangeRate,
      fx: p.fxDiff ?? 0,
    })),
    ...bills.map(({ e, vendor }) => ({
      kind: "bill" as const,
      date: e.paidDate ?? e.date,
      ref: e.description,
      party: vendor ?? "—",
      currency: e.currency ?? "",
      docAmount: e.total,
      carryingRate: e.exchangeRate,
      settledRate: e.paidRate ?? e.exchangeRate,
      fx: e.fxDiff ?? 0,
    })),
  ];
  return rows.sort((a, b) => b.date.localeCompare(a.date));
}

export async function listRevaluations(orgId: number) {
  return db.select().from(schema.fxRevaluations).where(eq(schema.fxRevaluations.orgId, orgId)).orderBy(desc(schema.fxRevaluations.date), desc(schema.fxRevaluations.id)).limit(20);
}
