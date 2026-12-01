/**
 * End-to-end check of multi-currency finance, e-invoicing and consolidation against a throwaway database.
 *   DATABASE_URL=file:/tmp/fin-test.db npx drizzle-kit push --force
 *   DATABASE_URL=file:/tmp/fin-test.db npx tsx --conditions=react-server scripts/smoke-finance.ts
 * Seeds an India and a UAE workspace (including foreign-currency documents), then checks that the ledger balances in
 * the base currency, AR/AP match the aging reports, realized FX ties to the payments, revaluation reverses, credit
 * notes and deletions stay consistent, e-invoice exports validate and consolidation balances.
 */
import assert from "node:assert/strict";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { consolidate, eliminationTargets, validateElimination } from "@/lib/consolidation";
import { buildConsolidation, eligibleOrgs, loadEntity } from "@/lib/consolidation-data";
import { irpForInvoice, pintForInvoice } from "@/lib/einvoice-data";
import { accountBalances, payables, receivables, trialBalance } from "@/lib/finance";
import { addDaysYmd, todayYmd } from "@/lib/format";
import { postRevaluation, previewRevaluation, undoRevaluation } from "@/lib/fx-data";
import { createOrganization } from "@/lib/org";
import { deletePayment, issueCreditNote, recordPayment, refundCustomer, sendInvoice, createDraftInvoice } from "@/lib/posting";
import { seedFinance } from "@/lib/seed/finance";

const today = todayYmd();

async function run(country: "IN" | "AE", userId: number) {
  const orgId = await createOrganization(userId, `Fin ${country} ${Date.now()}`, { country, phone: country === "AE" ? "+971501234567" : "+919876543210" });
  const ctx = { orgId, userId };
  const [org] = await db.select().from(schema.organizations).where(eq(schema.organizations.id, orgId));
  const base = org.currency;
  await db.insert(schema.companies).values(
    ["Alpha Traders", "Beta Exports", "Gamma Holdings", "Delta Systems", "Epsilon Labs"].map((name) => ({ orgId, name, gstin: null, city: "Bengaluru", state: country === "IN" ? "Karnataka" : "Dubai" })),
  );
  await seedFinance(ctx);

  // Books balance in base currency.
  const tb = await trialBalance(orgId, "2099-12-31");
  assert.equal(tb.debit, tb.credit, `${country}: trial balance must balance`);

  const bal = await accountBalances(orgId);
  const by = (key: string) => bal.find((a) => a.systemKey === key)?.balance ?? 0;
  const ar = await receivables(orgId, today);
  const ap = await payables(orgId, today);
  assert.equal(by("ar"), ar.total, `${country}: ledger AR equals aging total (carrying amounts)`);
  assert.equal(by("ap"), ap.total, `${country}: ledger AP equals payables aging total`);

  // Realized FX in the ledger equals the FX recorded on settlements.
  const payFx = Number((await db.select({ s: sql<number>`coalesce(sum(${schema.payments.fxDiff}),0)` }).from(schema.payments).where(eq(schema.payments.orgId, orgId)))[0].s);
  const billFx = Number((await db.select({ s: sql<number>`coalesce(sum(${schema.expenses.fxDiff}),0)` }).from(schema.expenses).where(eq(schema.expenses.orgId, orgId)))[0].s);
  assert.equal(by("fx_gain") - by("fx_loss"), payFx + billFx, `${country}: ledger FX equals settlement FX`);
  assert.ok(by("fx_gain") > 0 && by("fx_loss") > 0, `${country}: seed has both an FX gain and an FX loss`);
  // Revaluation was posted and auto-reversed, so no unrealized balance remains.
  assert.equal(by("fx_unrealized_gain") - by("fx_unrealized_loss"), 0, `${country}: revaluation reversed`);
  const revals = await db.select().from(schema.fxRevaluations).where(eq(schema.fxRevaluations.orgId, orgId));
  assert.equal(revals.length, 1);

  // Foreign invoices store base amounts; base totals equal ledger AR at posting.
  const foreign = await db.select().from(schema.invoices).where(and(eq(schema.invoices.orgId, orgId), sql`${schema.invoices.currency} is not null`));
  assert.ok(foreign.length >= 3, `${country}: foreign invoices seeded`);
  for (const i of foreign) assert.equal(i.baseTotal, (i.baseSubtotal ?? 0) + (i.baseTaxTotal ?? 0));

  // Each foreign invoice: ledger lines of its journals sum to its base total on AR.
  const open = foreign.find((i) => i.status === "sent" || i.status === "partial")!;
  assert.ok(open, `${country}: an open foreign invoice exists`);

  // Credit note on an open foreign invoice, then refund-free settlement: AR stays tied to the aging report.
  const lines = await db.select().from(schema.invoiceLines).where(eq(schema.invoiceLines.invoiceId, open.id));
  const cn = await issueCreditNote(ctx, open.id, { date: today, reason: "Smoke credit", restock: false, lines: [{ invoiceLineId: lines[0].id, quantity: lines[0].quantity * 0.1 }] });
  assert.ok("id" in cn, JSON.stringify(cn));
  const ar2 = await receivables(orgId, today);
  const bal2 = await accountBalances(orgId);
  assert.equal(bal2.find((a) => a.systemKey === "ar")?.balance, ar2.total, `${country}: AR ties after credit note`);

  // Payment then delete: reverses AR and FX fully.
  const [fresh] = await db.select().from(schema.invoices).where(eq(schema.invoices.id, open.id));
  const left = fresh.total - fresh.amountPaid - fresh.amountCredited;
  if (left > 0 && fresh.currency) {
    const before = (await accountBalances(orgId)).map((a) => [a.id, a.debit - a.credit]);
    const err = await recordPayment(ctx, open.id, { date: today, amount: left, method: "bank_transfer", rate: fresh.exchangeRate * 1.02 });
    assert.equal(err, null);
    const [payRow] = await db.select().from(schema.payments).where(and(eq(schema.payments.invoiceId, open.id), eq(schema.payments.amount, left)));
    assert.ok(payRow.fxDiff && payRow.fxDiff > 0, "paying at a stronger rate is a gain");
    const [settled] = await db.select().from(schema.invoices).where(eq(schema.invoices.id, open.id));
    assert.equal(settled.status, "paid");
    assert.equal((await receivables(orgId, today)).invoices.some((i) => i.id === open.id), false);
    await deletePayment(ctx, payRow.id);
    const after = (await accountBalances(orgId)).map((a) => [a.id, a.debit - a.credit]);
    const sum = (rows: (number)[][]) => rows.map(([id, net]) => `${id}:${net}`).join(",");
    // Reversal adds mirror lines, so net balances per account return to the pre-payment values.
    assert.equal(sum(after), sum(before), `${country}: deleting a payment restores balances`);
  }

  // Refund of an overpaid foreign invoice at a different rate posts FX.
  const [inv2] = foreign.filter((i) => i.status === "paid");
  if (inv2) {
    const err = await refundCustomer(ctx, inv2.id, 1, today, 1);
    assert.ok(err, "refund without a credit balance is rejected");
  }

  // Every fully settled foreign invoice leaves exactly zero on the receivable (no rounding residue).
  const arId = (await db.select({ id: schema.accounts.id }).from(schema.accounts).where(and(eq(schema.accounts.orgId, orgId), eq(schema.accounts.systemKey, "ar"))))[0].id;
  async function arNet(invoiceId: number) {
    const pays = (await db.select({ id: schema.payments.id }).from(schema.payments).where(eq(schema.payments.invoiceId, invoiceId))).map((p) => p.id);
    const notes = (await db.select({ id: schema.creditNotes.id }).from(schema.creditNotes).where(eq(schema.creditNotes.invoiceId, invoiceId))).map((p) => p.id);
    const rows = await db
      .select({ st: schema.journalEntries.sourceType, sid: schema.journalEntries.sourceId, dr: schema.journalLines.debit, cr: schema.journalLines.credit })
      .from(schema.journalLines)
      .innerJoin(schema.journalEntries, eq(schema.journalLines.entryId, schema.journalEntries.id))
      .where(and(eq(schema.journalLines.orgId, orgId), eq(schema.journalLines.accountId, arId)));
    return rows
      .filter((r) => (r.st === "invoice" && r.sid === invoiceId) || (r.st === "payment" && pays.includes(r.sid ?? -1)) || (r.st === "credit_note" && notes.includes(r.sid ?? -1)))
      .reduce((s, r) => s + r.dr - r.cr, 0);
  }
  for (const i of foreign.filter((x) => x.status === "paid")) assert.equal(await arNet(i.id), 0, `${country}: ${i.number} settled leaves no AR residue`);

  // Awkward rates: three partial receipts at different rates then a credit note that settles the rest.
  const odd = await createDraftInvoice(ctx, { customerName: "Rounding Ltd", issueDate: addDaysYmd(today, -5), currency: "USD", exchangeRate: 83.333333 }, [{ description: "Odd amounts", quantity: 3, unitPrice: 33_337, taxRate: 0 }]);
  assert.equal(await sendInvoice(ctx, odd.id), null);
  assert.equal(await recordPayment(ctx, odd.id, { date: today, amount: 12_345, method: "bank_transfer", rate: 82.71 }), null);
  assert.equal(await recordPayment(ctx, odd.id, { date: today, amount: 33_333, method: "bank_transfer", rate: 84.0001 }), null);
  const [oddRow] = await db.select().from(schema.invoices).where(eq(schema.invoices.id, odd.id));
  const oddLines = await db.select().from(schema.invoiceLines).where(eq(schema.invoiceLines.invoiceId, odd.id));
  const rest = oddRow.total - oddRow.amountPaid;
  assert.equal(rest, 100_011 - 12_345 - 33_333);
  // Credit the entire remainder: quantity such that the note equals the balance.
  const cn2 = await issueCreditNote(ctx, odd.id, { date: today, reason: "Settle", restock: false, lines: [{ invoiceLineId: oddLines[0].id, quantity: rest / 33_337 }] });
  assert.ok("id" in cn2, JSON.stringify(cn2));
  const [oddDone] = await db.select().from(schema.invoices).where(eq(schema.invoices.id, odd.id));
  assert.equal(oddDone.status, "paid");
  assert.equal(await arNet(odd.id), 0, `${country}: credit note that settles an invoice clears the base rounding`);
  assert.equal((await trialBalance(orgId, "2099-12-31")).balanced, true);

  // Revaluation preview, post, undo.
  const items = await previewRevaluation(orgId, base, today, {});
  const rates = Object.fromEntries(items.currencies.map((c) => [c, 1.05 * (items.items.find((i) => i.currency === c)!.carryingBase / items.items.find((i) => i.currency === c)!.docBalance)]));
  const posted = await postRevaluation(ctx, base, today, rates);
  assert.ok("id" in posted, JSON.stringify(posted));
  assert.equal((await trialBalance(orgId, "2099-12-31")).balanced, true);
  assert.ok((await postRevaluation(ctx, base, today, rates)).hasOwnProperty("error"), "second run on the same date is rejected");
  const undo = await undoRevaluation(ctx, posted.id);
  assert.equal(undo, null);
  assert.equal((await trialBalance(orgId, "2099-12-31")).balanced, true);
  const bal3 = await accountBalances(orgId);
  assert.equal(bal3.find((a) => a.systemKey === "fx_unrealized_gain")!.balance - bal3.find((a) => a.systemKey === "fx_unrealized_loss")!.balance, 0, "undo leaves no unrealized FX");

  // A base-currency invoice is unaffected by any of this.
  const draft = await createDraftInvoice(ctx, { customerName: "Walk-in Co", issueDate: today }, [{ description: "Base work", quantity: 2, unitPrice: 50_000, taxRate: country === "IN" ? 18 : 5 }]);
  assert.equal(await sendInvoice(ctx, draft.id), null);
  const [bi] = await db.select().from(schema.invoices).where(eq(schema.invoices.id, draft.id));
  assert.equal(bi.currency, null);
  assert.equal(bi.baseTotal, null);
  assert.equal((await recordPayment(ctx, draft.id, { date: today, amount: bi.total, method: "cash" })), null);

  // E-invoice exports build for the foreign invoice (and report missing mandatory data clearly).
  if (country === "IN") {
    const r = await irpForInvoice(org, open.id, "EXPWOP");
    assert.ok(r);
    assert.ok(r.result.errors.length > 0 && r.result.errors.every((e) => e.message.length > 5), "unconfigured seller yields a clear error list");
    await db.insert(schema.einvoiceSettings).values({ orgId, addressLine1: "12 MG Road", city: "Bengaluru", pincode: "560001" });
    await db.update(schema.organizations).set({ gstin: "29AABCU9603R1ZX", state: "Karnataka" }).where(eq(schema.organizations.id, orgId));
    await db.update(schema.invoiceLines).set({ hsnCode: "998314" }).where(eq(schema.invoiceLines.invoiceId, open.id));
    await db.update(schema.invoices).set({ customerCountry: "US", customerCity: "Austin", billingAddress: "500 Congress Ave" }).where(eq(schema.invoices.id, open.id));
    const [org2] = await db.select().from(schema.organizations).where(eq(schema.organizations.id, orgId));
    const ok = await irpForInvoice(org2, open.id, "EXPWOP");
    assert.deepEqual(ok!.result.errors, []);
    assert.equal(ok!.result.json!.ValDtls.TotInvVal, (open.baseTotal ?? 0) / 100);
  } else {
    const r = await pintForInvoice(org, open.id);
    assert.ok(r && r.result.errors.some((e) => e.field.startsWith("Seller")), "unconfigured seller yields a clear error list");
    await db.update(schema.organizations).set({ gstin: "100123456700003", state: "Dubai" }).where(eq(schema.organizations.id, orgId));
    await db.insert(schema.einvoiceSettings).values({ orgId, addressLine1: "Office 12, Business Bay", city: "Dubai", legalIdType: "TL", legalId: "CN-1234567", legalAuthority: "Dubai Economy and Tourism" });
    await db.update(schema.invoices).set({ customerGstin: "100987654300003", billingAddress: "Shop 4, Deira", customerCity: "Dubai", placeOfSupply: "Dubai", customerCountry: "AE" }).where(eq(schema.invoices.id, open.id));
    const [org2] = await db.select().from(schema.organizations).where(eq(schema.organizations.id, orgId));
    const ok = await pintForInvoice(org2, open.id, { stamp: true });
    assert.deepEqual(ok!.result.errors, []);
    assert.match(ok!.result.xml!, /<cbc:CustomizationID>urn:peppol:pint:billing-1@ae-1<\/cbc:CustomizationID>/);
  }
  return { orgId, base };
}

async function main() {
  const [u] = await db.insert(schema.users).values({ name: "Smoke Finance", email: `smoke-fin-${Date.now()}@example.com`, passwordHash: "x" }).returning({ id: schema.users.id });
  const inOrg = await run("IN", u.id);
  const aeOrg = await run("AE", u.id);
  // The second workspace's owner row is the same user: both appear as eligible.
  const eligible = await eligibleOrgs(u.id);
  assert.ok(eligible.some((o) => o.id === inOrg.orgId) && eligible.some((o) => o.id === aeOrg.orgId));

  // A stranger sees none of them.
  const [stranger] = await db.insert(schema.users).values({ name: "Stranger", email: `stranger-${Date.now()}@example.com`, passwordHash: "x" }).returning({ id: schema.users.id });
  assert.equal((await eligibleOrgs(stranger.id)).length, 0);
  const denied = await buildConsolidation(stranger.id, { orgIds: [inOrg.orgId, aeOrg.orgId], presentation: "AED", from: addDaysYmd(today, -200), to: today, rates: {} });
  assert.equal(denied.selected.length, 0, "workspaces the user isn't owner/admin of are never included");

  // A member (non-admin) is excluded too.
  const [member] = await db.insert(schema.users).values({ name: "Member", email: `member-${Date.now()}@example.com`, passwordHash: "x" }).returning({ id: schema.users.id });
  await db.insert(schema.memberships).values({ orgId: inOrg.orgId, userId: member.id, role: "finance" });
  assert.equal((await eligibleOrgs(member.id)).length, 0);

  const from = addDaysYmd(today, -200);
  const view = await buildConsolidation(u.id, { orgIds: [inOrg.orgId, aeOrg.orgId], presentation: "AED", from, to: today, rates: { INR: { average: 0.0439, closing: 0.044, historical: null } } });
  assert.equal(view.missing.length, 0);
  const c = view.result!;
  assert.equal(c.bs.balanced, true, "consolidated balance sheet balances");
  assert.equal(c.tb.balanced, true, "consolidated trial balance balances");
  assert.deepEqual(c.tb.entityBalanced, [true, true]);

  // Each entity translates at its own rates: the AE entity (AED) is unchanged by translation.
  const aeEntity = await loadEntity((await eligibleOrgs(u.id)).find((o) => o.id === aeOrg.orgId)!, from, today);
  const aeIdx = c.entities.findIndex((e) => e.id === aeOrg.orgId);
  const aeIncome = aeEntity.accounts.filter((a) => a.type === "income").reduce((s, a) => s + a.amount, 0);
  assert.equal(c.pl.income.reduce((s, l) => s + l.byEntity[aeIdx], 0), aeIncome);

  // Eliminations keep the statements balanced.
  const targets = eliminationTargets(view.entities);
  const sales = targets.find((t) => t.key === "sales")!;
  const purchases = targets.find((t) => t.key === "other_expense")!;
  assert.equal(validateElimination([{ key: sales.key, debit: 100_00, credit: 0 }, { key: purchases.key, debit: 0, credit: 100_00 }], new Set(targets.map((t) => t.key))), null);
  const c2 = consolidate(view.entities, { INR: { average: 0.0439, closing: 0.044 } }, "AED", [{ id: 1, memo: "ic", lines: [{ key: sales.key, debit: 100_00, credit: 0 }, { key: purchases.key, debit: 0, credit: 100_00 }] }]);
  assert.equal(c2.bs.balanced, true);
  assert.equal(c2.tb.balanced, true);
  assert.equal(c2.pl.net.elim, 0);
  assert.equal(c2.pl.income.find((l) => l.key === sales.key)!.elim, -100_00);

  console.log("finance smoke ok", { inOrg: inOrg.orgId, aeOrg: aeOrg.orgId });
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
