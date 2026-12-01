import assert from "node:assert/strict";
import { test } from "node:test";
import { consolidate, consolidationCsv, currenciesNeedingRates, missingRates, validateElimination, CTA_KEY, type EntityInput } from "../consolidation";
import { buildPintAeInvoice, isUaeTrn, tinOfTrn, type AeInvoiceInput } from "../einvoice-ae";
import { buildIrpInvoice, gstinCheckChar, irpBulkJson, irpDate, isGstinChecksumValid, parseSignedQr, splitAddress, validateIrpResponse, type IrpInvoiceInput } from "../einvoice-in";
import {
  baseAmounts,
  baseLines,
  convertMinor,
  formatRate,
  normalizeDocFx,
  parseRate,
  planBillPayment,
  planCollection,
  planCreditNote,
  planInvoice,
  planRefund,
  planRevaluation,
  planTotals,
  roundHalfAway,
  type PlannedLine,
} from "../fx";
import { amountInWords, formatMoney, fromMinor, minorDigits, minorFactor, toMinor } from "../money";
import { encodeQr, qrSvg } from "../qr";
import { buildStatement } from "../statements";

const balanced = (lines: PlannedLine[]) => {
  const t = planTotals(lines);
  assert.equal(t.debit, t.credit, `unbalanced: ${JSON.stringify(lines)}`);
};
const net = (lines: PlannedLine[], key: string) => lines.filter((l) => l.key === key).reduce((s, l) => s + (l.debit ?? 0) - (l.credit ?? 0), 0);

/* ───────────── Currencies & minor units ───────────── */

test("minor-unit digits: JPY 0, INR/AED/USD 2, KWD/BHD/OMR 3", () => {
  for (const [c, d] of [["JPY", 0], ["INR", 2], ["AED", 2], ["USD", 2], ["EUR", 2], ["GBP", 2], ["SAR", 2], ["QAR", 2], ["SGD", 2], ["AUD", 2], ["CAD", 2], ["KWD", 3], ["BHD", 3], ["OMR", 3]] as const) {
    assert.equal(minorDigits(c), d, c);
    assert.equal(minorFactor(c), 10 ** d);
  }
});

test("toMinor / fromMinor / formatMoney respect the currency's digits and keep INR/AED behaviour", () => {
  assert.equal(toMinor("1,234.56"), 123456);
  assert.equal(toMinor("1.005", "USD"), 101); // no binary-float surprise
  assert.equal(toMinor("12.345", "KWD"), 12345);
  assert.equal(toMinor("1500", "JPY"), 1500);
  assert.equal(fromMinor(12345, "OMR"), 12.345);
  assert.equal(fromMinor(2500, "JPY"), 2500);
  assert.equal(fromMinor(250050), 2500.5);
  assert.match(formatMoney(12345, "KWD"), /12\.345/);
  assert.match(formatMoney(150000, "JPY"), /150,000/);
  assert.doesNotMatch(formatMoney(150000, "JPY"), /\./);
  assert.match(formatMoney(100_000, "INR"), /1,000/);
  assert.equal(formatMoney(5000, "AED"), formatMoney(5000, "AED", { decimals: false }));
  assert.ok(Number.isNaN(toMinor("abc", "USD")));
});

test("amount in words handles 3-decimal and zero-decimal currencies", () => {
  assert.match(amountInWords(12_345, "KWD"), /twelve Kuwaiti dinars and three hundred forty-five fils only/i);
  assert.match(amountInWords(2_500, "JPY"), /two thousand five hundred yen only/i);
  assert.match(amountInWords(150_050, "SAR"), /one thousand five hundred Saudi riyals and fifty halalas only/i);
  assert.match(amountInWords(1_00_00_000_00, "INR"), /one crore rupees only/i);
});

/* ───────────── Conversion & rounding ───────────── */

test("convertMinor converts between currencies with different minor-unit digits", () => {
  assert.equal(convertMinor(100_00, "USD", "INR", 83.5), 8_350_00);
  assert.equal(convertMinor(1_000, "KWD", "INR", 270), 27_000);
  assert.equal(convertMinor(10_000, "JPY", "INR", 0.56), 560_000); // ¥10,000 @ 0.56 = ₹5,600.00
  assert.equal(convertMinor(560_000, "INR", "JPY", 1 / 0.56), 10_000);
  assert.equal(convertMinor(500, "INR", "INR", 99), 500, "same currency ignores the rate");
  assert.equal(convertMinor(0, "USD", "AED", 3.6725), 0);
});

test("rounding is half-away-from-zero and symmetric for refunds", () => {
  assert.equal(roundHalfAway(2.5), 3);
  assert.equal(roundHalfAway(-2.5), -3);
  assert.equal(roundHalfAway(1.005 * 100), 101);
  assert.equal(convertMinor(1, "USD", "AED", 3.5), 4);
  assert.equal(convertMinor(-1, "USD", "AED", 3.5), -4);
});

test("exchange rates are validated and normalised", () => {
  assert.equal(parseRate("83.5"), 83.5);
  assert.equal(parseRate("0.0442"), 0.0442);
  assert.equal(parseRate("1,234.5"), 1234.5);
  for (const bad of ["", "0", "-1", "abc", "1e12", null, undefined]) assert.equal(parseRate(bad as string | null | undefined), null, String(bad));
  assert.equal(formatRate(83.5), "83.5");
  assert.equal(formatRate(0.0442), "0.0442");
  assert.equal(formatRate(3.6725), "3.6725");
  assert.deepEqual(normalizeDocFx("INR", "INR", ""), { currency: null, rate: 1 });
  assert.deepEqual(normalizeDocFx("INR", "", ""), { currency: null, rate: 1 });
  assert.deepEqual(normalizeDocFx("INR", "USD", "83.4"), { currency: "USD", rate: 83.4 });
  assert.ok("error" in normalizeDocFx("INR", "USD", ""));
  assert.ok("error" in normalizeDocFx("INR", "XXX", "2"));
});

test("document base amounts convert once and add up (the journal always balances)", () => {
  const b = baseAmounts({ subtotal: 1_000_01, taxTotal: 180_01 }, "USD", "INR", 83.333333);
  assert.equal(b.total, b.subtotal + b.taxTotal);
  assert.equal(b.subtotal, Math.round(1_000_01 * 83.333333));
  balanced(planInvoice(b));
  assert.equal(net(planInvoice(b), "ar"), b.total);
  assert.equal(net(planInvoice(b), "sales"), -b.subtotal);
  assert.equal(net(planInvoice(b), "gst_out"), -b.taxTotal);
});

test("base-currency lines for tax returns add up to the ledger's base subtotal and tax", () => {
  const lines = [
    { amount: 33_33, taxAmount: 6_00 },
    { amount: 33_33, taxAmount: 6_00 },
    { amount: 33_34, taxAmount: 6_01 },
  ];
  const target = baseAmounts({ subtotal: 100_00, taxTotal: 18_01 }, "USD", "INR", 83.4137);
  const conv = baseLines(lines, "USD", "INR", 83.4137, target);
  assert.equal(conv.reduce((s, l) => s + l.amount, 0), target.subtotal);
  assert.equal(conv.reduce((s, l) => s + l.taxAmount, 0), target.taxTotal);
  assert.equal(baseLines(lines, "INR", "INR", 1, target), lines);
});

/* ───────────── Realized FX gain / loss and ledger balance ───────────── */

test("customer payment at a stronger rate books a realized FX gain; weaker rate a loss", () => {
  const base = baseAmounts({ subtotal: 1_000_00, taxTotal: 0 }, "USD", "INR", 83.4); // AR 83,400.00
  const gain = planCollection({ amount: 1_000_00, docBalance: 1_000_00, arBalanceBase: base.total, invoiceRate: 83.4, paymentRate: 84.2, docCurrency: "USD", base: "INR" });
  balanced(gain.lines);
  assert.equal(gain.arCleared, base.total);
  assert.equal(gain.bankBase, 84_200_00);
  assert.equal(gain.fx, 800_00);
  assert.equal(net(gain.lines, "fx_gain"), -800_00);
  assert.equal(net(gain.lines, "bank"), 84_200_00);
  assert.equal(net(gain.lines, "ar"), -base.total);

  const loss = planCollection({ amount: 1_000_00, docBalance: 1_000_00, arBalanceBase: base.total, invoiceRate: 83.4, paymentRate: 82.9, docCurrency: "USD", base: "INR" });
  balanced(loss.lines);
  assert.equal(loss.fx, -500_00);
  assert.equal(net(loss.lines, "fx_loss"), 500_00);

  const same = planCollection({ amount: 1_000_00, docBalance: 1_000_00, arBalanceBase: base.total, invoiceRate: 83.4, paymentRate: 83.4, docCurrency: "USD", base: "INR" });
  assert.equal(same.fx, 0);
  assert.equal(same.lines.some((l) => l.key.startsWith("fx_")), false);
});

test("partial then final payment clears the whole receivable with no rounding residue", () => {
  const rate = 83.333333;
  const total = 100_011; // $1,000.11
  const base = baseAmounts({ subtotal: total, taxTotal: 0 }, "USD", "INR", rate);
  let docBalance = total;
  let ar = base.total;
  let fxTotal = 0;
  let bankTotal = 0;
  for (const [amount, payRate] of [[12_345, 82.71], [33_333, 84.0001], [-1, 83.9]] as const) {
    const amt = amount < 0 ? docBalance : amount;
    const p = planCollection({ amount: amt, docBalance, arBalanceBase: ar, invoiceRate: rate, paymentRate: payRate, docCurrency: "USD", base: "INR" });
    balanced(p.lines);
    docBalance -= amt;
    ar -= p.arCleared;
    fxTotal += p.fx;
    bankTotal += p.bankBase;
  }
  assert.equal(docBalance, 0);
  assert.equal(ar, 0, "receivable is exactly zero once the invoice is settled");
  assert.equal(bankTotal - base.total, fxTotal, "cash received − booked AR = realized FX");
});

test("bill payment: paying fewer base units than booked is a gain, more is a loss", () => {
  const booked = convertMinor(900_00, "EUR", "INR", 90);
  const loss = planBillPayment({ total: 900_00, carryingBase: booked, payRate: 91.2, docCurrency: "EUR", base: "INR" });
  balanced(loss.lines);
  assert.equal(loss.fx, -1_080_00);
  assert.equal(net(loss.lines, "ap"), booked);
  assert.equal(net(loss.lines, "bank"), -convertMinor(900_00, "EUR", "INR", 91.2));
  assert.equal(net(loss.lines, "fx_loss"), 1_080_00);
  const gain = planBillPayment({ total: 900_00, carryingBase: booked, payRate: 89, docCurrency: "EUR", base: "INR" });
  balanced(gain.lines);
  assert.equal(gain.fx, 900_00);
  assert.equal(net(gain.lines, "fx_gain"), -900_00);
});

test("credit notes post at the invoice rate; a settling note also clears the base rounding", () => {
  const base = baseAmounts({ subtotal: 50_00, taxTotal: 9_00 }, "USD", "INR", 83.3333);
  const plain = planCreditNote(base);
  balanced(plain);
  assert.equal(net(plain, "ar"), -base.total);
  const withResidue = planCreditNote(base, 3);
  balanced(withResidue);
  assert.equal(net(withResidue, "ar"), -(base.total + 3));
  assert.equal(net(withResidue, "fx_loss"), 3);
  const negative = planCreditNote(base, -2);
  balanced(negative);
  assert.equal(net(negative, "fx_gain"), -2);
});

test("refund of a customer credit balance posts FX against the carrying rate", () => {
  const r = planRefund({ amount: 100_00, docCredit: 100_00, arCreditBase: 8_340_00, invoiceRate: 83.4, refundRate: 84, docCurrency: "USD", base: "INR" });
  balanced(r.lines);
  assert.equal(r.arCleared, 8_340_00);
  assert.equal(r.bankBase, 8_400_00);
  assert.equal(r.fx, -60_00);
  assert.equal(net(r.lines, "fx_loss"), 60_00);
});

test("period-end revaluation: unrealized FX on open AR/AP balances at the entered rates", () => {
  const plan = planRevaluation(
    [
      { kind: "ar", id: 1, number: "INV-1", currency: "USD", docBalance: 1_000_00, carryingBase: 83_400_00 },
      { kind: "ar", id: 2, number: "INV-2", currency: "EUR", docBalance: 500_00, carryingBase: 45_050_00 },
      { kind: "ap", id: 3, number: "Bill", currency: "USD", docBalance: 200_00, carryingBase: 16_720_00 },
      { kind: "ap", id: 4, number: "Skipped", currency: "GBP", docBalance: 10_00, carryingBase: 1_000_00 },
    ],
    { USD: 84, EUR: 90 },
    "INR",
  );
  assert.equal(plan.rows.length, 3, "currencies without a rate are skipped");
  assert.equal(plan.arAdjustment, 600_00 + -50_00);
  assert.equal(plan.apAdjustment, 80_00);
  assert.equal(plan.netGainLoss, 550_00 - 80_00);
  balanced(plan.lines);
  assert.equal(net(plan.lines, "ar"), 550_00);
  assert.equal(net(plan.lines, "ap"), -80_00);
  assert.equal(net(plan.lines, "fx_unrealized_gain"), -470_00);

  const lossy = planRevaluation([{ kind: "ap", id: 1, number: "B", currency: "USD", docBalance: 100_00, carryingBase: 8_000_00 }], { USD: 85 }, "INR");
  balanced(lossy.lines);
  assert.equal(lossy.netGainLoss, -500_00);
  assert.equal(net(lossy.lines, "fx_unrealized_loss"), 500_00);
  assert.equal(planRevaluation([], { USD: 1 }, "INR").lines.length, 0);
});

test("customer statements show document currency per row with base balances", () => {
  const s = buildStatement(
    {
      invoices: [{ id: 1, number: "INV-1", issueDate: "2026-10-01", dueDate: "2026-10-31", status: "partial", total: 1_000_00, currency: "USD", exchangeRate: 83.4, baseTotal: 83_400_00 }],
      payments: [{ id: 1, invoiceId: 1, date: "2026-10-10", amount: 400_00, exchangeRate: 84, arBase: 33_360_00 }],
      creditNotes: [],
    },
    "2026-10-01",
    "2026-10-31",
  );
  assert.equal(s.rows[0].currency, "USD");
  assert.equal(s.rows[0].docAmount, 1_000_00);
  assert.equal(s.rows[0].debit, 83_400_00);
  assert.equal(s.rows[1].credit, 33_360_00, "AR carrying amount is cleared, not the cash received");
  assert.equal(s.closingBalance, 50_040_00);
  assert.deepEqual(s.docBalances, { USD: 600_00 });
  assert.equal(s.aging.current, 50_040_00);
});

/* ───────────── Consolidation ───────────── */

const acct = (key: string, code: string, name: string, type: "asset" | "liability" | "equity" | "income" | "expense", amount: number) => ({ key, code, name, type, amount });

// A balanced AED entity and a balanced INR entity (assets = liabilities + equity + prior earnings + current profit).
const aeEntity: EntityInput = {
  id: 1,
  name: "Gulf LLC",
  currency: "AED",
  priorEarnings: 20_000_00,
  accounts: [
    acct("bank", "1000", "Bank", "asset", 170_000_00),
    acct("ar", "1100", "Receivables", "asset", 40_000_00),
    acct("ap", "2000", "Payables", "liability", 30_000_00),
    acct("equity", "3000", "Equity", "equity", 100_000_00),
    acct("sales", "4000", "Sales", "income", 80_000_00),
    acct("rent", "6100", "Rent", "expense", 20_000_00),
  ],
};
const inEntity: EntityInput = {
  id: 2,
  name: "India Pvt",
  currency: "INR",
  priorEarnings: 500_000_00,
  accounts: [
    acct("bank", "1000", "Bank", "asset", 4_600_000_00),
    acct("ar", "1100", "Receivables", "asset", 1_000_000_00),
    acct("ap", "2000", "Payables", "liability", 600_000_00),
    acct("equity", "3000", "Equity", "equity", 2_500_000_00),
    acct("sales", "4000", "Sales", "income", 2_000_000_00),
    acct("rent", "6100", "Rent", "expense", 600_000_00),
    acct("custom:expense:travel", "6300", "Travel", "expense", 400_000_00),
  ],
};

test("consolidation translates P&L at the average rate, balance sheet at closing, and plugs a translation reserve", () => {
  const c = consolidate([aeEntity, inEntity], { INR: { average: 0.044, closing: 0.0445 } }, "AED", []);
  assert.equal(c.entities.length, 2);
  // AED entity is untouched by translation.
  const sales = c.pl.income.find((l) => l.key === "sales")!;
  assert.equal(sales.byEntity[0], 80_000_00);
  assert.equal(sales.byEntity[1], Math.round(2_000_000_00 * 0.044));
  assert.equal(sales.total, sales.byEntity[0] + sales.byEntity[1]);
  const bank = c.bs.assets.find((l) => l.key === "bank")!;
  assert.equal(bank.byEntity[1], Math.round(4_600_000_00 * 0.0445));
  // Each entity balances on its own; the reserve is the difference.
  assert.equal(c.bs.balanced, true);
  const cta = c.bs.equity.find((l) => l.key === CTA_KEY)!;
  assert.equal(cta.byEntity[0], 0, "no reserve for the presentation-currency entity");
  assert.ok(cta.byEntity[1] !== 0);
  const inA = c.bs.totals.assets.byEntity[1];
  const inLE = c.bs.totals.liabilities.byEntity[1] + c.bs.totals.equity.byEntity[1];
  assert.equal(inA, inLE, "entity column balances including its reserve");
  // Trial balance: every entity column sums to zero, total debits = credits.
  assert.deepEqual(c.tb.entityBalanced, [true, true]);
  assert.equal(c.tb.balanced, true);
  assert.equal(c.pl.net.total, c.pl.income.reduce((s, l) => s + l.total, 0) - c.pl.expenses.reduce((s, l) => s + l.total, 0));
});

test("equity can use a separate historical rate", () => {
  const withHist = consolidate([aeEntity, inEntity], { INR: { average: 0.044, closing: 0.0445, historical: 0.043 } }, "AED", []);
  const noHist = consolidate([aeEntity, inEntity], { INR: { average: 0.044, closing: 0.0445 } }, "AED", []);
  const eq1 = withHist.bs.equity.find((l) => l.key === "equity")!.byEntity[1];
  assert.equal(eq1, Math.round(2_500_000_00 * 0.043));
  assert.notEqual(eq1, noHist.bs.equity.find((l) => l.key === "equity")!.byEntity[1]);
  assert.equal(withHist.bs.balanced, true);
  assert.equal(withHist.tb.balanced, true);
});

test("intercompany eliminations sit in their own column and keep the statements balanced", () => {
  const els = [{ id: 1, memo: "Intercompany sales", lines: [{ key: "sales", debit: 10_000_00, credit: 0 }, { key: "rent", debit: 0, credit: 10_000_00 }] }];
  const c = consolidate([aeEntity, inEntity], { INR: { average: 0.044, closing: 0.0445 } }, "AED", els);
  const sales = c.pl.income.find((l) => l.key === "sales")!;
  assert.equal(sales.elim, -10_000_00);
  assert.equal(sales.total, sales.byEntity[0] + sales.byEntity[1] - 10_000_00);
  assert.equal(c.pl.expenses.find((l) => l.key === "rent")!.elim, -10_000_00);
  assert.equal(c.pl.net.elim, 0, "eliminating both sides leaves profit unchanged");
  assert.equal(c.bs.balanced, true);
  assert.equal(c.tb.balanced, true);

  const bs = consolidate([aeEntity, inEntity], { INR: { average: 0.044, closing: 0.0445 } }, "AED", [{ id: 2, memo: "AR/AP", lines: [{ key: "ap", debit: 5_000_00, credit: 0 }, { key: "ar", debit: 0, credit: 5_000_00 }] }]);
  assert.equal(bs.bs.totals.assets.elim, -5_000_00);
  assert.equal(bs.bs.totals.liabilities.elim, -5_000_00);
  assert.equal(bs.bs.balanced, true);

  const unknown = consolidate([aeEntity], {}, "AED", [{ id: 3, memo: "x", lines: [{ key: "nope", debit: 1, credit: 0 }] }]);
  assert.deepEqual(unknown.unknownElimKeys, ["nope"]);
});

test("elimination entries must be known, one-sided per line and balanced", () => {
  const keys = new Set(["sales", "rent"]);
  assert.equal(validateElimination([{ key: "sales", debit: 100, credit: 0 }, { key: "rent", debit: 0, credit: 100 }], keys), null);
  assert.match(validateElimination([{ key: "sales", debit: 100, credit: 0 }, { key: "rent", debit: 0, credit: 90 }], keys)!, /equal/);
  assert.match(validateElimination([{ key: "sales", debit: 100, credit: 0 }], keys)!, /two lines/);
  assert.match(validateElimination([{ key: "x", debit: 100, credit: 0 }, { key: "rent", debit: 0, credit: 100 }], keys)!, /Choose a line/);
  assert.match(validateElimination([{ key: "sales", debit: 100, credit: 100 }, { key: "rent", debit: 0, credit: 100 }], keys)!, /either a debit or a credit/);
});

test("rates are only needed for entities outside the presentation currency", () => {
  assert.deepEqual(currenciesNeedingRates([aeEntity, inEntity], "AED"), ["INR"]);
  assert.deepEqual(currenciesNeedingRates([aeEntity, inEntity], "USD"), ["AED", "INR"]);
  assert.deepEqual(missingRates([aeEntity, inEntity], "AED", {}), ["INR"]);
  assert.deepEqual(missingRates([aeEntity, inEntity], "AED", { INR: { average: 0.044, closing: 0.0445 } }), []);
  assert.deepEqual(missingRates([aeEntity], "AED", {}), []);
});

test("consolidated CSV has a column per entity, eliminations and the consolidated total", () => {
  const c = consolidate([aeEntity, inEntity], { INR: { average: 0.044, closing: 0.0445 } }, "AED", []);
  const csv = consolidationCsv(c, "pl");
  const [head, ...rows] = csv.replace("\uFEFF", "").split("\n");
  assert.equal(head, "Line,Gulf LLC,India Pvt,Eliminations,Consolidated (AED)");
  assert.ok(rows.some((r) => r.startsWith("4000 Sales,80000.00,")));
  assert.ok(rows.some((r) => r.startsWith("Net profit,")));
  assert.match(consolidationCsv(c, "bs"), /Currency translation reserve/);
  assert.match(consolidationCsv(c, "tb"), /Total debits/);
});

/* ───────────── India: NIC IRP e-invoice ───────────── */

const gstin = (first14: string) => first14 + gstinCheckChar(first14);
const SELLER_GSTIN = gstin("29AABCU9603R1Z");
const BUYER_GSTIN = gstin("27AAACB1234C1Z");

const irpBase = (): IrpInvoiceInput => ({
  number: "INV-1001",
  date: "2026-11-05",
  status: "sent",
  supplyType: "B2B",
  baseCurrency: "INR",
  placeOfSupply: "Maharashtra",
  seller: { gstin: SELLER_GSTIN, legalName: "Northwind Technologies", address1: "12 MG Road", location: "Bengaluru", pincode: "560001", state: "Karnataka", phone: "+91 98765 43210", email: "accounts@northwind.test" },
  buyer: { gstin: BUYER_GSTIN, legalName: "Bluepeak Logistics", address1: "5 Marine Drive", location: "Mumbai", pincode: "400001", state: "Maharashtra" },
  lines: [
    { description: "ERP implementation", hsn: "998314", quantity: 1, amount: 100_000_00, taxAmount: 18_000_00, taxRate: 18 },
    { description: "Router", hsn: "85176290", quantity: 4, unit: "NOS", amount: 20_000_00, taxAmount: 3_600_00, taxRate: 18 },
  ],
});

test("IRP JSON (schema 1.1) carries every mandatory block and consistent totals", () => {
  const r = buildIrpInvoice(irpBase());
  assert.deepEqual(r.errors, []);
  const j = r.json!;
  assert.equal(j.Version, "1.1");
  assert.deepEqual(j.TranDtls, { TaxSch: "GST", SupTyp: "B2B", RegRev: "N", EcmGstin: null, IgstOnIntra: "N" });
  assert.deepEqual(j.DocDtls, { Typ: "INV", No: "INV-1001", Dt: "05/11/2026" });
  assert.equal(j.SellerDtls.Gstin, SELLER_GSTIN);
  assert.equal(j.SellerDtls.Stcd, "29");
  assert.equal(j.SellerDtls.Pin, 560001);
  assert.equal(j.SellerDtls.Ph, "919876543210");
  assert.equal(j.BuyerDtls.Stcd, "27");
  assert.equal(j.BuyerDtls.Pos, "27");
  assert.equal(j.ItemList.length, 2);
  assert.equal(j.ItemList[0].HsnCd, "998314");
  assert.equal(j.ItemList[0].IsServc, "Y");
  assert.equal(j.ItemList[1].IsServc, "N");
  assert.equal(j.ItemList[1].Unit, "NOS");
  assert.equal(j.ItemList[1].UnitPrice, 5000);
  // Maharashtra supply from Karnataka is inter-state → IGST only.
  assert.equal(j.ItemList[0].IgstAmt, 18_000);
  assert.equal(j.ItemList[0].CgstAmt, 0);
  assert.equal(j.ValDtls.AssVal, 120_000);
  assert.equal(j.ValDtls.IgstVal, 21_600);
  assert.equal(j.ValDtls.TotInvVal, 141_600);
  assert.equal(j.ValDtls.TotInvVal, (j.ItemList as { TotItemVal: number }[]).reduce((s, i) => s + i.TotItemVal, 0));
  assert.equal(JSON.parse(irpBulkJson([j]))[0].DocDtls.No, "INV-1001", "bulk file is an array of invoices");
});

test("IRP: same-state supply splits CGST + SGST", () => {
  const input = irpBase();
  input.placeOfSupply = "Karnataka";
  input.buyer = { ...input.buyer, gstin: gstin("29AAACB1234C1Z"), state: "Karnataka" };
  input.lines = [{ description: "Support", hsn: "998313", quantity: 1, amount: 1_000_01, taxAmount: 180_01, taxRate: 18 }];
  const j = buildIrpInvoice(input).json!;
  assert.equal(j.ItemList[0].CgstAmt, 90);
  assert.equal(j.ItemList[0].SgstAmt, 90.01);
  assert.equal(j.ItemList[0].IgstAmt, 0);
  assert.equal(j.ValDtls.CgstVal + j.ValDtls.SgstVal, 180.01);
});

test("IRP validation lists every missing or malformed mandatory field", () => {
  const bad = irpBase();
  bad.seller = { ...bad.seller, gstin: "", legalName: "AB", pincode: "5600", location: "Bn", address1: "" };
  bad.buyer = { ...bad.buyer, gstin: "27ABC", pincode: "000000" };
  bad.lines = [
    { description: "No HSN", hsn: null, quantity: 1, amount: 100, taxAmount: 18, taxRate: 18 },
    { description: "Bad HSN", hsn: "12345", quantity: 0, amount: 100, taxAmount: 13, taxRate: 13 },
  ];
  bad.number = "0-INV";
  const r = buildIrpInvoice(bad);
  assert.equal(r.json, null);
  const fields = r.errors.map((e) => e.field);
  for (const f of ["SellerDtls.Gstin", "SellerDtls.LglNm", "SellerDtls.Pin", "SellerDtls.Loc", "SellerDtls.Addr1", "BuyerDtls.Gstin", "DocDtls.No", "ItemList[1].HsnCd", "ItemList[2].HsnCd", "ItemList[2].Qty", "ItemList[2].GstRt"]) {
    assert.ok(fields.includes(f), `expected an error for ${f}; got ${fields.join(", ")}`);
  }
  assert.ok(r.errors.every((e) => e.message.length > 10));
});

test("IRP validation: state codes must agree with the GSTIN, drafts and non-INR books are rejected", () => {
  const wrongState = irpBase();
  wrongState.seller.state = "Maharashtra"; // GSTIN says 29 (Karnataka)
  assert.ok(buildIrpInvoice(wrongState).errors.some((e) => e.field === "SellerDtls.Stcd"));
  const draft = irpBase();
  draft.status = "draft";
  assert.ok(buildIrpInvoice(draft).errors.some((e) => /sent invoices/.test(e.message)));
  const aed = irpBase();
  aed.baseCurrency = "AED";
  assert.ok(buildIrpInvoice(aed).errors.some((e) => /INR/.test(e.message)));
  const same = irpBase();
  same.buyer.gstin = SELLER_GSTIN;
  assert.ok(buildIrpInvoice(same).errors.some((e) => /same/.test(e.message)));
  const noBuyer = irpBase();
  noBuyer.buyer.gstin = "";
  assert.ok(buildIrpInvoice(noBuyer).errors.some((e) => e.field === "BuyerDtls.Gstin"));
});

test("IRP exports: URP buyer, place of supply 96 and ExpDtls; WOP supplies can't carry tax", () => {
  const exp = irpBase();
  exp.supplyType = "EXPWP";
  exp.buyer = { ...exp.buyer, gstin: "", location: "Austin", address1: "500 Congress Ave", state: null };
  exp.buyerCountry = "US";
  exp.foreignCurrency = { code: "USD", total: 1_700_00 };
  const r = buildIrpInvoice(exp);
  assert.deepEqual(r.errors, []);
  assert.equal(r.json!.BuyerDtls.Gstin, "URP");
  assert.equal(r.json!.BuyerDtls.Pos, "96");
  assert.equal(r.json!.BuyerDtls.Stcd, "96");
  assert.equal(r.json!.BuyerDtls.Pin, 999999);
  assert.deepEqual(r.json!.ExpDtls, { RefClm: "N", ForCur: "USD", CntCode: "US" });
  assert.equal(r.json!.ValDtls.TotInvValFc, 1_700);
  assert.equal(r.json!.ItemList[0].IgstAmt, 18_000);

  const wop = { ...exp, supplyType: "EXPWOP" as const };
  assert.ok(buildIrpInvoice(wop).errors.some((e) => /can't carry GST/.test(e.message)));
  wop.lines = wop.lines.map((l) => ({ ...l, taxAmount: 0, taxRate: 0 }));
  assert.deepEqual(buildIrpInvoice(wop).errors, []);
  const noCountry = { ...exp, buyerCountry: null };
  assert.ok(buildIrpInvoice(noCountry).errors.some((e) => e.field === "ExpDtls.CntCode"));
});

test("GSTIN format and checksum, date format and address splitting", () => {
  assert.equal(isGstinChecksumValid(SELLER_GSTIN), true);
  assert.equal(isGstinChecksumValid(SELLER_GSTIN.slice(0, 14) + (SELLER_GSTIN[14] === "A" ? "B" : "A")), false);
  assert.equal(isGstinChecksumValid("99ABCDE1234F1Z5"), false);
  assert.equal(irpDate("2026-02-03"), "03/02/2026");
  assert.deepEqual(splitAddress("12 MG Road, Indiranagar\nBengaluru, Karnataka 560038"), { line1: "12 MG Road, Indiranagar", line2: "Bengaluru, Karnataka 560038" });
});

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const IRN = "a".repeat(32) + "0123456789abcdef".repeat(2);
const signedQr = (data: object) => `${b64url({ alg: "RS256" })}.${b64url({ data: JSON.stringify(data), iss: "NIC" })}.c2ln`;

test("signed QR from the IRP is decoded and cross-checked against the invoice", () => {
  const qr = signedQr({ SellerGstin: SELLER_GSTIN, DocNo: "INV-1001", TotInvVal: 1416, Irn: IRN });
  const parsed = parseSignedQr(qr);
  assert.ok(parsed.ok && parsed.payload.Irn === IRN);
  assert.equal(parseSignedQr("not.a.jwt!").ok, false);
  const inv = { number: "INV-1001", sellerGstin: SELLER_GSTIN, total: 141_600 };
  const ok = validateIrpResponse({ ackNo: "112010001234567", ackDate: "2026-11-05 14:25:00", signedQr: qr }, inv);
  assert.ok(ok.ok);
  assert.ok(ok.ok && ok.value.irn === IRN, "IRN is taken from the QR when left blank");
  const wrongDoc = validateIrpResponse({ irn: IRN, ackNo: "112010001234567", ackDate: "2026-11-05 14:25:00", signedQr: qr }, { ...inv, number: "INV-1002" });
  assert.ok(!wrongDoc.ok && wrongDoc.errors.some((e) => /INV-1001/.test(e)));
  const wrongTotal = validateIrpResponse({ irn: IRN, ackNo: "112010001234567", ackDate: "2026-11-05 14:25:00", signedQr: qr }, { ...inv, total: 999_00 });
  assert.ok(!wrongTotal.ok);
  const bad = validateIrpResponse({ irn: "abc", ackNo: "", ackDate: "yesterday" }, inv);
  assert.ok(!bad.ok && bad.errors.length >= 3);
});

/* ───────────── UAE: PINT AE e-invoice ───────────── */

const aeBase = (): AeInvoiceInput => ({
  number: "INV-2001",
  uuid: "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
  status: "sent",
  issueDate: "2026-11-05",
  dueDate: "2026-12-05",
  currency: "AED",
  exchangeRate: 1,
  iban: "AE070331234567890123456",
  seller: { name: "Northwind Trading LLC", trn: "100123456700003", street: "Office 12, Business Bay", city: "Dubai", emirate: "Dubai", country: "AE", legalIdType: "TL", legalId: "CN-1234567", legalAuthority: "Dubai Economy and Tourism" },
  buyer: { name: "Bluepeak FZE", trn: "100987654300003", street: "Shop 4, Deira", city: "Dubai", emirate: "Dubai", country: "AE" },
  lines: [
    { description: "ERP implementation", quantity: 1, unitPrice: 10_000_00, amount: 10_000_00, taxAmount: 500_00, taxRate: 5, taxCode: "SR" },
    { description: "Router", quantity: 2, unit: "pcs", unitPrice: 1_000_00, amount: 2_000_00, taxAmount: 0, taxRate: 0, taxCode: "ZR", isGoods: true, hsn: "85176290" },
  ],
});

test("PINT AE XML has the mandatory UBL elements in the specified order", () => {
  const r = buildPintAeInvoice(aeBase());
  assert.deepEqual(r.errors, []);
  const x = r.xml!;
  assert.match(x, /^<\?xml version="1.0" encoding="UTF-8"\?>/);
  assert.match(x, /<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"/);
  assert.match(x, /<cbc:CustomizationID>urn:peppol:pint:billing-1@ae-1<\/cbc:CustomizationID>/);
  assert.match(x, /<cbc:ProfileID>urn:peppol:bis:billing<\/cbc:ProfileID>/);
  assert.match(x, /<cbc:ProfileExecutionID>00000000<\/cbc:ProfileExecutionID>/);
  assert.match(x, /<cbc:ID>INV-2001<\/cbc:ID>/);
  assert.match(x, /<cbc:UUID>3f2504e0-4f89-41d3-9a0c-0305e82c3301<\/cbc:UUID>/);
  assert.match(x, /<cbc:IssueDate>2026-11-05<\/cbc:IssueDate>/);
  assert.match(x, /<cbc:InvoiceTypeCode>380<\/cbc:InvoiceTypeCode>/);
  assert.match(x, /<cbc:DocumentCurrencyCode>AED<\/cbc:DocumentCurrencyCode>/);
  assert.match(x, /<cbc:EndpointID schemeID="0235">1001234567<\/cbc:EndpointID>/, "seller electronic address = 0235 + TIN");
  assert.match(x, /<cbc:EndpointID schemeID="0235">1009876543<\/cbc:EndpointID>/);
  assert.match(x, /<cac:PartyTaxScheme><cbc:CompanyID>100123456700003<\/cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT<\/cbc:ID>/);
  assert.match(x, /<cbc:CountrySubentity>DXB<\/cbc:CountrySubentity>/);
  assert.match(x, /<cbc:CompanyID schemeAgencyID="TL" schemeAgencyName="Dubai Economy and Tourism">CN-1234567<\/cbc:CompanyID>/);
  assert.match(x, /<cbc:PaymentMeansCode>30<\/cbc:PaymentMeansCode>/);
  assert.match(x, /<cbc:TaxableAmount currencyID="AED">10000.00<\/cbc:TaxableAmount><cbc:TaxAmount currencyID="AED">500.00<\/cbc:TaxAmount><cac:TaxCategory><cbc:ID>S<\/cbc:ID><cbc:Percent>5.00<\/cbc:Percent>/);
  assert.match(x, /<cbc:ID>Z<\/cbc:ID><cbc:Percent>0.00<\/cbc:Percent>/);
  assert.match(x, /<cbc:TaxExclusiveAmount currencyID="AED">12000.00/);
  assert.match(x, /<cbc:TaxInclusiveAmount currencyID="AED">12500.00/);
  assert.match(x, /<cbc:PayableAmount currencyID="AED">12500.00/);
  assert.match(x, /<cbc:InvoicedQuantity unitCode="H87">2<\/cbc:InvoicedQuantity>/);
  assert.match(x, /<cbc:ItemClassificationCode listID="HS">85176290<\/cbc:ItemClassificationCode>/);
  assert.equal((x.match(/<cac:InvoiceLine>/g) ?? []).length, 2);
  // Element order follows UBL 2.1: header → parties → payment means → tax total → monetary total → lines.
  const order = ["CustomizationID", "ProfileID", "ProfileExecutionID", "<cbc:ID>", "UUID", "IssueDate", "InvoiceTypeCode", "DocumentCurrencyCode", "AccountingSupplierParty", "AccountingCustomerParty", "PaymentMeans>", "TaxTotal>", "LegalMonetaryTotal>", "InvoiceLine>"].map((k) => x.indexOf(k));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.ok(order.every((i) => i >= 0));
});

test("PINT AE: foreign-currency invoices carry the exchange rate and AED amounts", () => {
  const usd = aeBase();
  usd.currency = "USD";
  usd.exchangeRate = 3.6725;
  usd.lines = [{ description: "Licence", quantity: 1, unitPrice: 1_000_00, amount: 1_000_00, taxAmount: 50_00, taxRate: 5, taxCode: "SR" }];
  const r = buildPintAeInvoice(usd);
  assert.deepEqual(r.errors, []);
  const x = r.xml!;
  assert.match(x, /<cbc:TaxCurrencyCode>AED<\/cbc:TaxCurrencyCode>/);
  assert.match(x, /<cac:TaxExchangeRate><cbc:SourceCurrencyCode>USD<\/cbc:SourceCurrencyCode><cbc:TargetCurrencyCode>AED<\/cbc:TargetCurrencyCode><cbc:CalculationRate>3.6725<\/cbc:CalculationRate><cbc:MathematicOperatorCode>Multiply/);
  assert.match(x, /<cac:TaxTotal><cbc:TaxAmount currencyID="AED">183.63<\/cbc:TaxAmount><\/cac:TaxTotal>/);
  assert.match(x, /<cac:ItemPriceExtension><cbc:Amount currencyID="AED">3856.13<\/cbc:Amount><cac:TaxTotal><cbc:TaxAmount currencyID="AED">183.63/);
  assert.match(x, /<cbc:PayableAmount currencyID="USD">1050.00/);
  usd.exchangeRate = 0;
  assert.ok(buildPintAeInvoice(usd).errors.some((e) => /ibr-159-ae/.test(e.message)));
});

test("PINT AE validation: TRN rule, mandatory seller/buyer data, status and credit-transfer warnings", () => {
  assert.equal(isUaeTrn("100123456700003"), true);
  assert.equal(isUaeTrn("200123456700003"), false);
  assert.equal(isUaeTrn("100123456700004"), false);
  assert.equal(isUaeTrn("10012345670003"), false);
  assert.equal(tinOfTrn("100123456700003"), "1001234567");

  const bad = aeBase();
  bad.seller = { ...bad.seller, trn: "123", street: "", city: "", emirate: "Narnia", legalId: null, legalIdType: null };
  bad.buyer = { ...bad.buyer, trn: null, name: "" };
  bad.status = "void";
  bad.uuid = "";
  bad.lines = [{ description: "", quantity: 0, unitPrice: 1, amount: 1, taxAmount: 0, taxRate: 7, taxCode: "SR" }];
  const r = buildPintAeInvoice(bad);
  assert.equal(r.xml, null);
  const fields = r.errors.map((e) => e.field);
  for (const f of ["Seller.TRN", "Seller.Street", "Seller.City", "Seller.Emirate", "Seller.LegalId", "Buyer.Name", "Buyer.TRN", "Invoice.ID", "Invoice.UUID", "InvoiceLine[1].Item.Name", "InvoiceLine[1].InvoicedQuantity", "InvoiceLine[1].ClassifiedTaxCategory"]) {
    assert.ok(fields.includes(f), `expected ${f}; got ${fields.join(", ")}`);
  }
  assert.ok(r.errors.some((e) => /IBR-132-AE/.test(e.message)));

  const noIban = aeBase();
  noIban.iban = null;
  const w = buildPintAeInvoice(noIban);
  assert.ok(w.xml && w.warnings.some((x) => x.field === "PaymentMeans"));
  assert.match(w.xml!, /<cbc:PaymentMeansCode>1<\/cbc:PaymentMeansCode>/);

  const tl = aeBase();
  tl.seller.legalAuthority = "";
  assert.ok(buildPintAeInvoice(tl).errors.some((e) => e.field === "Seller.Authority"));
  const exempt = aeBase();
  exempt.lines = [{ description: "Residential lease", quantity: 1, unitPrice: 5_000_00, amount: 5_000_00, taxAmount: 0, taxRate: 0, taxCode: "EX" }];
  const ex = buildPintAeInvoice(exempt);
  assert.ok(ex.xml && ex.warnings.some((x) => /exemption/i.test(x.message)));
  assert.match(ex.xml!, /<cbc:TaxExemptionReason>/);
});

test("PINT AE escapes XML special characters", () => {
  const esc = aeBase();
  esc.buyer.name = `Fish & Chips <"Co"> 'Ltd'`;
  const x = buildPintAeInvoice(esc).xml!;
  assert.match(x, /Fish &amp; Chips &lt;&quot;Co&quot;&gt; &apos;Ltd&apos;/);
  assert.doesNotMatch(x, /Fish & Chips/);
});

/* ───────────── QR code for the printed IRP signed QR ───────────── */

const matrixHash = (m: boolean[][]) => {
  let h = 0x811c9dc5;
  for (const row of m) for (const c of row) h = Math.imul(h ^ (c ? 1 : 0), 0x01000193) >>> 0;
  return h.toString(16);
};

test("QR encoder matches reference matrices (verified against an independent encoder and decoder)", () => {
  assert.equal(matrixHash(encodeQr("A", "L").modules), "57d4e8f1");
  assert.equal(matrixHash(encodeQr("https://example.com/inv/INV-1001", "M").modules), "c82f18f1");
});

test("QR structure: size by version, finder patterns, timing pattern, deterministic output", () => {
  for (const [len, ecc] of [[10, "L"], [150, "M"], [500, "Q"], [1100, "M"], [1800, "L"]] as const) {
    const text = "x".repeat(len);
    const qr = encodeQr(text, ecc);
    assert.equal(qr.size, qr.version * 4 + 17);
    const m = qr.modules;
    for (const [ox, oy] of [[0, 0], [qr.size - 7, 0], [0, qr.size - 7]]) {
      for (let i = 0; i < 7; i++) {
        assert.equal(m[oy][ox + i], true);
        assert.equal(m[oy + 6][ox + i], true);
        assert.equal(m[oy + i][ox], true);
        assert.equal(m[oy + i][ox + 6], true);
      }
      assert.equal(m[oy + 3][ox + 3], true);
      assert.equal(m[oy + 1][ox + 1], false);
    }
    for (let i = 8; i < qr.size - 8; i++) {
      assert.equal(m[6][i], i % 2 === 0, "horizontal timing pattern");
      assert.equal(m[i][6], i % 2 === 0, "vertical timing pattern");
    }
    assert.equal(m[qr.size - 8][8], true, "dark module");
    assert.deepEqual(encodeQr(text, ecc).modules, m);
  }
  assert.throws(() => encodeQr("x".repeat(3000), "M"));
});

test("QR format information is a valid BCH codeword for the chosen ECC level and mask", () => {
  const qr = encodeQr("INV-1001", "Q");
  const bits: number[] = [];
  for (let i = 0; i <= 5; i++) bits.push(qr.modules[i][8] ? 1 : 0);
  bits.push(qr.modules[7][8] ? 1 : 0, qr.modules[8][8] ? 1 : 0, qr.modules[8][7] ? 1 : 0);
  for (let i = 9; i < 15; i++) bits.push(qr.modules[8][14 - i] ? 1 : 0);
  const fmt = bits.reduce((v, b, i) => v | (b << i), 0) ^ 0x5412;
  const data = fmt >> 10;
  assert.equal(data >> 3, 3, "Q level bits");
  assert.equal(data & 7, qr.mask);
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  assert.equal(((data << 10) | rem) ^ 0, fmt);
});

test("QR SVG renders the module matrix with a quiet zone", () => {
  const svg = qrSvg("INV-1001", { ecc: "M" });
  const qr = encodeQr("INV-1001", "M");
  assert.match(svg, new RegExp(`viewBox="0 0 ${qr.size + 8} ${qr.size + 8}"`));
  assert.match(svg, /^<svg[^>]+><rect[^>]+\/><path d="M/);
  const dark = qr.modules.flat().filter(Boolean).length;
  const covered = [...svg.matchAll(/h(\d+)v1/g)].reduce((s, m) => s + Number(m[1]), 0);
  assert.equal(covered, dark);
});
