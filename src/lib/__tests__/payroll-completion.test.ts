import assert from "node:assert/strict";
import { test } from "node:test";
import { annualTax, computeIndiaPayslip } from "../payroll";
import { computeUaePayroll } from "../payroll-ae";
import { compareRegimes, defaultWindow, effectiveDeclaration, parseAmounts, parseDeclared, type DeclarationRecord } from "../payroll-declarations";
import { buildForm16 } from "../payroll-form16";
import {
  ADPF,
  CAP_RATE_AED,
  GPSSA,
  effectivePensionScheme,
  gpssaContribution,
  pensionContribution,
  suggestPensionScheme,
  workEmirateOf,
  type ContractSalary,
} from "../payroll-pension-ae";
import {
  EMPTY_DECLARATION,
  ageCategory,
  chapterVIA,
  computeAnnualTax,
  fyOfPeriod,
  hraExemption,
  monthlyTds,
  monthsRemainingInFy,
  taxOnIncome,
  taxYearConfig,
  type EffectiveDeclaration,
} from "../payroll-tax-in";
import type { PayslipBreakdown } from "../payroll-types";

const R = 100;
const L = 1_00_000 * R;
const decl = (d: Partial<EffectiveDeclaration>): EffectiveDeclaration => ({ ...EMPTY_DECLARATION, ...d });
/** Tax in rupees incl. cess, rounded as the engine does. */
const tax = (regime: "new" | "old", taxableRupees: number, age: "general" | "senior" | "super_senior" = "general", fy = 2025) =>
  taxOnIncome(fy, regime, age, taxableRupees * R).total / R;

/* ───────── slabs: new regime ───────── */

test("new regime FY25-26: nil to ₹12L taxable through the 87A rebate", () => {
  assert.equal(tax("new", 4_00_000), 0);
  assert.equal(taxOnIncome(2025, "new", "general", 8_00_000 * R).slabTax / R, 20_000); // 5% of 4L, wiped out by the rebate
  assert.equal(tax("new", 8_00_000), 0);
  assert.equal(tax("new", 12_00_000), 0);
});

test("new regime: ₹15L salary → ₹97,500 (taxable 14.25L)", () => {
  // 20,000 + 40,000 + 15% × 2.25L = 93,750 → +4% cess
  assert.equal(annualTax(15_00_000 * R) / R, 97_500);
  assert.equal(tax("new", 14_25_000), 97_500);
});

test("new regime: ₹24L taxable-band arithmetic and 30% top slab", () => {
  assert.equal(tax("new", 23_25_000), 292_500);
  // above 24L: 3,00,000 + 30% of the excess; taxable 30L → 3,00,000 + 1,80,000 = 4,80,000 (+cess)
  assert.equal(tax("new", 30_00_000), 499_200);
});

/* ───────── 87A edge cases ───────── */

test("87A new regime: marginal relief just above ₹12L — tax never exceeds the income above the limit", () => {
  assert.equal(tax("new", 12_00_010), 10); // slab tax would be ₹60,001; relief caps pre-cess tax at ₹10
  assert.equal(taxOnIncome(2025, "new", "general", 12_05_000 * R).total / R, 5_200); // 5,000 × 1.04
  const t = taxOnIncome(2025, "new", "general", 12_70_000 * R);
  assert.equal(t.marginalRelief87A / R, 500);
  assert.equal(t.total / R, 72_800); // 70,000 × 1.04
  // No relief once slab tax is already below the excess income (₹12.75L: 71,250 < 75,000).
  assert.equal(taxOnIncome(2025, "new", "general", 12_75_000 * R).marginalRelief87A, 0);
});

test("87A new regime: ₹12.75L salary is tax-free after the ₹75,000 standard deduction", () => {
  assert.equal(annualTax(12_75_000 * R), 0);
  assert.equal(annualTax(12_80_000 * R) / R, 5_200);
});

test("87A old regime: rebate up to ₹5L taxable only, no marginal relief", () => {
  assert.equal(tax("old", 5_00_000), 0);
  // ₹10 over: slab ₹12,502 and no rebate → ×1.04 = 13,002 → rounded to ₹13,000
  assert.equal(tax("old", 5_00_010), 13_000);
  assert.equal(taxOnIncome(2025, "old", "general", 5_00_010 * R).rebate87A, 0);
  // Salary ₹5.5L less ₹50,000 standard deduction is exactly ₹5L → nil
  const r = computeAnnualTax({ fy: 2025, regime: "old", age: "general", grossSalary: 5_50_000 * R, basicDa: 0, hraReceived: 0, epf: 0, professionalTax: 0, decl: EMPTY_DECLARATION, metro: true });
  assert.equal(r.totalTax, 0);
  assert.equal(r.standardDeduction, 50_000 * R);
});

/* ───────── slabs: old regime, ages, surcharge ───────── */

test("old regime FY25-26 slabs (general): 2.5L nil, 5%, 20%, 30%", () => {
  assert.equal(tax("old", 10_00_000), 117_000); // (12,500 + 1,00,000) × 1.04
  assert.equal(tax("old", 15_00_000), 273_000); // (12,500 + 1,00,000 + 1,50,000) × 1.04
});

test("old regime: senior (3L nil) and super-senior (5L nil) exemption limits", () => {
  assert.equal(tax("old", 6_00_000, "senior"), 31_200); // 10,000 + 20,000 = 30,000 → +cess
  assert.equal(tax("old", 6_00_000, "super_senior"), 20_800); // 20% of 1L
  assert.equal(tax("old", 6_00_000, "general"), 33_800); // (12,500 + 20,000) × 1.04
});

test("age category: age reached by 31 March of the year", () => {
  assert.equal(ageCategory("1960-01-01", 2025), "senior");
  assert.equal(ageCategory("1966-04-01", 2025), "general"); // turns 60 on 1 Apr 2026
  assert.equal(ageCategory("1966-03-31", 2025), "senior");
  assert.equal(ageCategory("1945-06-15", 2025), "super_senior");
  assert.equal(ageCategory(null, 2025), "general");
});

test("surcharge bands with marginal relief (new regime, cap 25%)", () => {
  assert.equal(tax("new", 60_00_000), 1_578_720); // 13,80,000 + 10% surcharge = 15,18,000 → +cess
  const near = taxOnIncome(2025, "new", "general", 50_10_000 * R);
  assert.ok(near.surchargeMarginalRelief > 0);
  assert.equal(near.total / R, 1_133_600); // capped at tax on ₹50L (10,80,000) + ₹10,000, then 4% cess
  // 2Cr+ is 25% in the new regime, but old regime goes to 37% above ₹5Cr
  assert.equal(taxOnIncome(2025, "new", "general", 6_00_00_000 * R).surchargeRate, 25);
  assert.equal(taxOnIncome(2025, "old", "general", 6_00_00_000 * R).surchargeRate, 37);
});

test("FY 2026-27 config: same slabs, widened 50% HRA city list", () => {
  assert.equal(tax("new", 14_25_000, "general", 2026), 97_500);
  assert.ok(taxYearConfig(2026).hraMetroCities.includes("Bengaluru"));
  assert.ok(!taxYearConfig(2025).hraMetroCities.includes("Bengaluru"));
  assert.equal(taxYearConfig(2031).fy, 2026); // future years use the latest configured year
});

/* ───────── HRA ───────── */

test("HRA exemption: least of HRA received, rent − 10% basic, 50%/40% basic", () => {
  // metro: min(2,40,000; 3,00,000 − 60,000; 3,00,000) = 2,40,000
  assert.equal(hraExemption({ hraReceived: 2_40_000 * R, basicDa: 6_00_000 * R, rentPaid: 3_00_000 * R, metro: true }).exempt, 2_40_000 * R);
  // non-metro, rent is the smallest: 1,80,000 − 60,000 = 1,20,000 (40% limit would be 2,40,000)
  assert.equal(hraExemption({ hraReceived: 2_40_000 * R, basicDa: 6_00_000 * R, rentPaid: 1_80_000 * R, metro: false }).exempt, 1_20_000 * R);
  // metro limit bites: 50% × 4L = 2L < HRA 3L < rent − 10% 3.6L
  assert.equal(hraExemption({ hraReceived: 3_00_000 * R, basicDa: 4_00_000 * R, rentPaid: 4_00_000 * R, metro: true }).exempt, 2_00_000 * R);
  assert.equal(hraExemption({ hraReceived: 3_00_000 * R, basicDa: 4_00_000 * R, rentPaid: 4_00_000 * R, metro: false }).exempt, 1_60_000 * R);
  // rent below 10% of basic, or no rent → nothing
  assert.equal(hraExemption({ hraReceived: 1_00_000 * R, basicDa: 6_00_000 * R, rentPaid: 50_000 * R, metro: true }).exempt, 0);
  assert.equal(hraExemption({ hraReceived: 1_00_000 * R, basicDa: 6_00_000 * R, rentPaid: 0, metro: true }).exempt, 0);
});

/* ───────── Chapter VI-A and annual computation ───────── */

test("Chapter VI-A: section caps, EPF counts towards 80C, 80D senior limits", () => {
  const lines = chapterVIA(2025, "old", decl({ sec80C: 1_50_000 * R, nps1B: 80_000 * R, health80DSelf: 40_000 * R, health80DParents: 60_000 * R, parentsSenior: true, eduLoanInterest: 30_000 * R, donations100: 10_000 * R, donations50: 20_000 * R }), 9_00_000 * R, 21_600 * R);
  const by = Object.fromEntries(lines.map((l) => [l.code, l.amount / R]));
  assert.equal(by["80c"], 1_50_000); // 1.5L + EPF capped
  assert.equal(by["nps1b"], 50_000);
  assert.equal(by["80d_self"], 25_000); // non-senior self limit
  assert.equal(by["80d_parents"], 50_000); // senior parents limit
  assert.equal(by["80e"], 30_000);
  assert.equal(by["80g"], 20_000); // 100% of 10k + 50% of 20k
});

test("new regime allows only employer NPS (14% of basic); old regime caps it at 10%", () => {
  const d = decl({ nps2: 2_00_000 * R, sec80C: 1_50_000 * R });
  assert.deepEqual(chapterVIA(2025, "new", d, 10_00_000 * R, 0).map((l) => [l.code, l.amount / R]), [["nps2", 1_40_000]]);
  assert.equal(chapterVIA(2025, "old", d, 10_00_000 * R, 0).find((l) => l.code === "nps2")!.amount / R, 1_00_000);
});

test("old regime annual tax: ₹12L salary with 80C 1.5L, NPS 50k, 80D 25k", () => {
  const r = computeAnnualTax({
    fy: 2025, regime: "old", age: "general", grossSalary: 12 * L, basicDa: 6 * L, hraReceived: 0, epf: 0, professionalTax: 0, metro: true,
    decl: decl({ sec80C: 1_50_000 * R, nps1B: 50_000 * R, health80DSelf: 25_000 * R }),
  });
  assert.equal(r.taxableIncome / R, 9_25_000); // 12L − 50k std − 2.25L deductions
  assert.equal(r.totalTax / R, 101_400); // (12,500 + 20% × 4.25L) × 1.04
  // Same salary on the new regime
  const n = computeAnnualTax({ fy: 2025, regime: "new", age: "general", grossSalary: 12 * L, basicDa: 6 * L, hraReceived: 0, epf: 0, professionalTax: 0, metro: true, decl: EMPTY_DECLARATION });
  assert.equal(n.totalTax, 0); // taxable 11.25L ≤ 12L
  assert.equal(n.deductions.length, 0);
});

test("old regime: HRA, home-loan interest (₹2L cap) and professional tax reduce taxable income; new regime ignores them", () => {
  const input = {
    fy: 2025, age: "general" as const, grossSalary: 18 * L, basicDa: 9 * L, hraReceived: 4_50_000 * R, epf: 21_600 * R, professionalTax: 2_400 * R, metro: true,
    decl: decl({ rentPaid: 3 * L, homeLoanInterest: 2_50_000 * R }),
  };
  const old = computeAnnualTax({ ...input, regime: "old" });
  assert.equal(old.hra!.exempt / R, 2_10_000); // min(4.5L, 3L − 90k, 4.5L)
  assert.equal(old.housePropertyLoss / R, 2_00_000);
  // 18L − 2.1L − 50k − 2.4k − 2L house-property loss − 80C (EPF 21.6k)
  assert.equal(old.taxableIncome / R, 18_00_000 - 2_10_000 - 50_000 - 2_400 - 2_00_000 - 21_600);
  const nw = computeAnnualTax({ ...input, regime: "new" });
  assert.equal(nw.exemptions, 0);
  assert.equal(nw.housePropertyLoss, 0);
  assert.equal(nw.professionalTax, 0);
  assert.equal(nw.taxableIncome / R, 17_25_000);
});

test("deductions are limited to gross total income", () => {
  const r = computeAnnualTax({ fy: 2025, regime: "old", age: "general", grossSalary: 3_00_000 * R, basicDa: 1_50_000 * R, hraReceived: 0, epf: 0, professionalTax: 0, metro: true, decl: decl({ sec80C: 1_50_000 * R }) });
  assert.equal(r.taxableIncome, 1_00_000 * R); // 3L − 50k std = 2.5L, 80C 1.5L → 1L
  assert.equal(r.totalTax, 0);
});

/* ───────── monthly TDS spreading ───────── */

test("financial-year month helpers", () => {
  assert.equal(fyOfPeriod("2026-04"), 2026);
  assert.equal(fyOfPeriod("2027-03"), 2026);
  assert.equal(monthsRemainingInFy("2026-04"), 12);
  assert.equal(monthsRemainingInFy("2026-12"), 4);
  assert.equal(monthsRemainingInFy("2027-03"), 1);
});

const base18L = { annualCtc: 18 * L, pfEnrolled: true, metro: true, daysInMonth: 30, paidDays: 30 };
const zero = { gross: 0, basic: 0, hra: 0, pf: 0, pt: 0, tds: 0 };

test("TDS April: annual tax ÷ 12 under the new regime (₹18L CTC)", () => {
  // taxable 17.25L → 1,45,000 × 1.04 = 1,50,800 → ÷ 12 = 12,566.67 → ₹12,567
  const p = computeIndiaPayslip({ ...base18L, tax: { period: "2026-04", regime: "new", age: "general", ytd: zero, decl: null } });
  assert.equal(p.tds, 12_567 * R);
  assert.equal(p.tdsDetail!.monthsRemaining, 12);
  assert.match(p.breakdown.notes![0], /new tax regime/);
});

test("TDS spreads the remaining tax over the remaining months and settles to the exact annual tax in March", () => {
  // June: two months done at ₹12,567 each
  const jun = computeIndiaPayslip({ ...base18L, tax: { period: "2026-06", regime: "new", age: "general", ytd: { gross: 3_00_000 * R, basic: 1_50_000 * R, hra: 75_000 * R, pf: 3_600 * R, pt: 400 * R, tds: 25_134 * R }, decl: null } });
  assert.equal(jun.tds, 12_567 * R); // (1,50,800 − 25,134) ÷ 10 = 12,566.6
  // March: eleven months done → whatever is left, so the year totals exactly the annual tax
  const mar = computeIndiaPayslip({ ...base18L, tax: { period: "2027-03", regime: "new", age: "general", ytd: { gross: 16_50_000 * R, basic: 8_25_000 * R, hra: 4_12_500 * R, pf: 19_800 * R, pt: 2_200 * R, tds: 11 * 12_567 * R }, decl: null } });
  assert.equal(mar.tds + 11 * 12_567 * R, 1_50_800 * R);
});

test("TDS when payroll starts mid-year: earlier months are assumed at the steady rate so tax isn't understated", () => {
  // First app run is November for a long-standing ₹18L employee: Apr–Oct (7 months) have no payslips here.
  const nov = computeIndiaPayslip({ ...base18L, tax: { period: "2026-11", regime: "new", age: "general", ytd: zero, ytdMonths: 0, gapMonths: 7, decl: null } });
  assert.equal(nov.tdsDetail!.projectedGross, 18 * L); // full year, not just the 5 months left
  assert.equal(nov.tdsDetail!.alreadyDeducted, 7 * 12_567 * R);
  assert.equal(nov.tds, 12_566 * R); // (1,50,800 − 87,969) ÷ 5
  // Without the gap the same employee would be taxed on 5 months of income only
  const naive = computeIndiaPayslip({ ...base18L, tax: { period: "2026-11", regime: "new", age: "general", ytd: zero, decl: null } });
  assert.equal(naive.tds, 0);
});

test("TDS follows the old regime and declarations; PF counts towards 80C", () => {
  const d = decl({ sec80C: 1_50_000 * R, nps1B: 50_000 * R });
  const p = computeIndiaPayslip({ ...base18L, tax: { period: "2026-04", regime: "old", age: "general", ytd: zero, decl: d } });
  // taxable 15,47,600: 12,500 + 1,00,000 + 30% × 5,47,600 = 2,76,780 → ×1.04 = 2,87,851 → ₹2,87,850 → ÷ 12 = 23,987.5 → ₹23,988
  assert.equal(p.tdsDetail!.taxableIncome / R, 15_47_600);
  assert.equal(p.tdsDetail!.annualTax / R, 287_850);
  assert.equal(p.tds, 23_988 * R);
  assert.ok(p.tds > 12_567 * R); // without rent or a home loan the old regime costs more than the new one at ₹18L
  // ₹3L rent in a metro and ₹2L home-loan interest cut the old-regime TDS sharply
  const withRent = computeIndiaPayslip({ ...base18L, tax: { period: "2026-04", regime: "old", age: "general", ytd: zero, decl: decl({ ...d, rentPaid: 3 * L, homeLoanInterest: 2 * L }) } });
  assert.ok(withRent.tds < p.tds);
});

test("TDS: a bonus is taxed once and not projected into later months; mid-year declaration changes re-spread the balance", () => {
  const noBonus = computeIndiaPayslip({ ...base18L, tax: { period: "2026-04", regime: "new", age: "general", ytd: zero, decl: null } });
  const bonus = computeIndiaPayslip({ ...base18L, bonus: 1 * L, tax: { period: "2026-04", regime: "new", age: "general", ytd: zero, decl: null } });
  // ₹1L extra income is taxed at 20% + cess = ₹20,800 for the year, i.e. ₹1,733 more a month — not ₹1L × 12.
  assert.equal(bonus.tds - noBonus.tds, 1_733 * R);
  // Employee declares a big deduction in September; the TDS already deducted stays, the rest is re-spread over 7 months.
  const d = decl({ sec80C: 1_50_000 * R, nps1B: 50_000 * R });
  const sep = monthlyTds({
    fy: 2026, period: "2026-09", regime: "old", age: "general", decl: d, metro: true,
    ytd: { gross: 7_50_000 * R, basic: 3_75_000 * R, hra: 1_87_500 * R, pf: 9_000 * R, pt: 1_000 * R, tds: 5 * 12_567 * R },
    current: { gross: 1_50_000 * R, basic: 75_000 * R, hra: 37_500 * R, pf: 1_800 * R, pt: 200 * R },
    future: { gross: 1_50_000 * R, basic: 75_000 * R, hra: 37_500 * R, pf: 1_800 * R, pt: 200 * R },
  });
  assert.equal(sep.monthsRemaining, 7);
  assert.equal(sep.annual.totalTax / R, 287_850);
  assert.equal(sep.tds, Math.round((287_850 * R - 5 * 12_567 * R) / 7 / R) * R);
});

test("TDS is never negative when earlier months over-deducted", () => {
  const p = monthlyTds({
    fy: 2026, period: "2027-01", regime: "new", age: "general", decl: EMPTY_DECLARATION, metro: true,
    ytd: { gross: 13_50_000 * R, basic: 0, hra: 0, pf: 0, pt: 0, tds: 5_00_000 * R },
    current: { gross: 1_50_000 * R, basic: 0, hra: 0, pf: 0, pt: 0 },
    future: { gross: 1_50_000 * R, basic: 0, hra: 0, pf: 0, pt: 0 },
  });
  assert.equal(p.tds, 0);
});

/* ───────── declarations: windows, proof, verified amounts ───────── */

test("declaration amounts: declared until the proof deadline, verified amounts afterwards", () => {
  const w = defaultWindow(2026);
  assert.deepEqual(w, { declareFrom: "2026-04-01", declareTo: "2026-12-31", proofFrom: "2027-01-01", proofTo: "2027-02-15" });
  const rec: DeclarationRecord = {
    regime: "old",
    status: "proof_submitted",
    declared: JSON.stringify({ sec80C: 1_50_000 * R, rentPaid: 2 * L, selfSenior: true }),
    verified: JSON.stringify({ sec80C: 1_00_000 * R }),
  };
  const before = effectiveDeclaration(rec, "2027-01", w);
  assert.equal(before.regime, "old");
  assert.equal(before.decl.sec80C, 1_50_000 * R);
  assert.equal(before.decl.rentPaid, 2 * L);
  assert.equal(before.decl.selfSenior, true);
  const after = effectiveDeclaration(rec, "2027-03", w); // March starts after the proof deadline
  assert.equal(after.decl.sec80C, 1_00_000 * R);
  assert.equal(after.decl.rentPaid, 0); // unproven rent no longer counts
  const verified = effectiveDeclaration({ ...rec, status: "verified" }, "2026-05", w);
  assert.equal(verified.decl.sec80C, 1_00_000 * R); // verified amounts apply from the moment HR verifies
});

test("no declaration means new regime; corrupt JSON reads as empty", () => {
  const r = effectiveDeclaration(null, "2026-04", defaultWindow(2026));
  assert.equal(r.regime, "new");
  assert.deepEqual(r.decl, EMPTY_DECLARATION);
  assert.equal(parseAmounts("{oops").sec80C, 0);
  assert.equal(parseDeclared(JSON.stringify({ sec80C: -5, rentMetro: true })).sec80C, 0);
  assert.equal(parseDeclared(JSON.stringify({ rentMetro: true })).rentMetro, true);
});

/* ───────── Form 16 ───────── */

function slip(period: string, gross: number, tds: number, extra: Partial<Record<"pf" | "pt", number>> = {}): { period: string; gross: number; breakdown: PayslipBreakdown } {
  return {
    period,
    gross,
    breakdown: {
      earnings: [
        { code: "basic", label: "Basic", amount: gross / 2 },
        { code: "hra", label: "HRA", amount: gross / 4 },
        { code: "special", label: "Special allowance", amount: gross / 4 },
        { code: "reimbursement", label: "Expense reimbursements", amount: 999 * R },
      ],
      deductions: [
        { code: "pf", label: "PF", amount: extra.pf ?? 0, account: "pf_payable" },
        { code: "pt", label: "PT", amount: extra.pt ?? 0, account: "pt_payable" },
        { code: "tds", label: "TDS", amount: tds, account: "tds_payable" },
      ],
      employer: [],
    },
  };
}

test("Form 16: quarterly TDS, regime-aware tax and balance for a full year", () => {
  const periods = ["2025-04", "2025-05", "2025-06", "2025-07", "2025-08", "2025-09", "2025-10", "2025-11", "2025-12", "2026-01", "2026-02", "2026-03"];
  const slips = periods.map((p) => slip(p, 1_50_000 * R, 12_567 * R, { pf: 1_800 * R, pt: 200 * R }));
  const f = buildForm16({ fy: 2025, slips, declaration: null, window: defaultWindow(2025), dob: null, metro: true, today: "2026-06-01" });
  assert.equal(f.formName, "Form 16");
  assert.equal(f.yearLabel, "Assessment year 2026-27");
  assert.equal(f.provisional, false);
  assert.equal(f.regime, "new");
  assert.equal(f.tax.grossSalary, 18 * L); // reimbursements excluded
  assert.equal(f.tax.totalTax / R, 150_800);
  assert.deepEqual(f.quarters.map((q) => q.tds / R), [37_701, 37_701, 37_701, 37_701]);
  assert.equal(f.tdsDeducted / R, 150_804);
  assert.equal(f.balance / R, -4); // TDS rounding leaves a ₹4 refund
  assert.equal(f.employeePf, 21_600 * R);
});

test("Form 16: old regime with verified declaration, Form 130 naming from FY 2026-27, provisional while the year runs", () => {
  const periods = ["2026-04", "2026-05"];
  const slips = periods.map((p) => slip(p, 1_50_000 * R, 0, { pf: 1_800 * R }));
  const declaration: DeclarationRecord = { regime: "old", status: "verified", declared: JSON.stringify({ sec80C: 1_50_000 * R }), verified: JSON.stringify({ sec80C: 1_00_000 * R }) };
  const f = buildForm16({ fy: 2026, slips, declaration, window: defaultWindow(2026), dob: "1990-01-01", metro: false, today: "2026-07-01" });
  assert.equal(f.formName, "Form 130");
  assert.equal(f.yearLabel, "Tax year 2026-27");
  assert.equal(f.provisional, true);
  assert.equal(f.regime, "old");
  assert.equal(f.tax.deductions.find((l) => l.section === "80C")!.amount, (1_00_000 + 3_600) * R); // verified ₹1L (not the declared ₹1.5L) + EPF ₹3,600
});

/* ───────── UAE pension schemes ───────── */

const aed = (n: number) => n * R;
const salary = (basic: number, housing = 0, transport = 0, other = 0): ContractSalary => ({ basic: aed(basic), housing: aed(housing), transport: aed(transport), other: aed(other) });
const ctx = { joinDate: "2024-06-01", period: "2026-06" };

test("pension scheme suggestion from nationality and work emirate", () => {
  assert.equal(suggestPensionScheme({ nationality: "AE", workEmirate: "Abu Dhabi" }), "adpf");
  assert.equal(suggestPensionScheme({ nationality: "AE", workEmirate: "Dubai" }), "gpssa");
  assert.equal(suggestPensionScheme({ nationality: "AE", workEmirate: null }), "gpssa");
  assert.equal(suggestPensionScheme({ nationality: "SA", workEmirate: "Dubai" }), "gcc_sa");
  assert.equal(suggestPensionScheme({ nationality: "KW", workEmirate: null }), "gcc_kw");
  assert.equal(suggestPensionScheme({ nationality: "BH", workEmirate: null }), "gcc_bh");
  assert.equal(suggestPensionScheme({ nationality: "OM", workEmirate: null }), "gcc_om");
  assert.equal(suggestPensionScheme({ nationality: "QA", workEmirate: null }), "gcc_qa");
  assert.equal(suggestPensionScheme({ nationality: "IN", workEmirate: "Dubai" }), "none");
  assert.equal(suggestPensionScheme({ nationality: null, workEmirate: null }), "none");
  // Explicit choice wins; an invalid stored value falls back to the suggestion.
  assert.equal(effectivePensionScheme("none", { nationality: "AE", workEmirate: "Dubai" }), "none");
  assert.equal(effectivePensionScheme("bogus", { nationality: "AE", workEmirate: "Dubai" }), "gpssa");
  const regions = ["Abu Dhabi", "Dubai", "Sharjah"];
  assert.equal(workEmirateOf("Office, Abu Dhabi", "Dubai", regions), "Abu Dhabi");
  assert.equal(workEmirateOf("Remote", "Dubai", regions), "Dubai");
  assert.equal(workEmirateOf(null, null, regions), null);
});

test("GPSSA unchanged: 11% / 12.5%, 15% from AED 20,000, bounded 3,000–70,000", () => {
  const g = gpssaContribution(aed(10_000));
  assert.deepEqual([g.employee, g.employer], [aed(1_100), aed(1_250)]);
  assert.equal(gpssaContribution(aed(100_000)).base, GPSSA.maxSalary);
  const p = pensionContribution("gpssa", salary(30_000), ctx);
  assert.deepEqual([p.employee, p.employer], [aed(3_300), aed(4_500)]);
});

test("ADPF: new members 11% + 15% (cap AED 100,000); members before 31 Oct 2023 5% + 15% (cap AED 150,000)", () => {
  const n = pensionContribution("adpf", salary(30_000, 8_000, 2_000), { joinDate: "2024-01-01", period: "2026-06" });
  assert.equal(n.base, aed(40_000));
  assert.deepEqual([n.employee, n.employer], [aed(4_400), aed(6_000)]);
  const legacy = pensionContribution("adpf", salary(30_000, 8_000, 2_000), { joinDate: "2020-01-01", period: "2026-06" });
  assert.deepEqual([legacy.employee, legacy.employer], [aed(2_000), aed(6_000)]);
  const big = pensionContribution("adpf", salary(100_000, 30_000), { joinDate: "2024-01-01", period: "2026-06" });
  assert.equal(big.base, ADPF.maxSalaryNew);
  assert.deepEqual([big.employee, big.employer], [aed(11_000), aed(15_000)]);
  const bigLegacy = pensionContribution("adpf", salary(100_000, 30_000), { joinDate: "2020-01-01", period: "2026-06" });
  assert.equal(bigLegacy.base, aed(130_000));
  assert.deepEqual([bigLegacy.employee, bigLegacy.employer], [aed(6_500), aed(19_500)]);
});

test("GCC Saudi (GOSI): 9% + 9% on basic + housing, capped at SAR 45,000", () => {
  const p = pensionContribution("gcc_sa", salary(20_000, 5_000, 2_000, 1_000), ctx);
  assert.equal(p.base, aed(25_000)); // transport and other are not insurable
  assert.deepEqual([p.employee, p.employer], [aed(2_250), aed(2_250)]);
  const capBase = Math.round(45_000 * CAP_RATE_AED.SAR * R);
  const big = pensionContribution("gcc_sa", salary(60_000, 10_000), ctx);
  assert.equal(big.base, capBase);
  assert.equal(big.employee, Math.round(capBase * 0.09));
});

test("GCC Kuwait (PIFSS): employer 11%, employee 7.5% + 2.5% on the first KWD 1,500, base capped at KWD 2,750", () => {
  const p = pensionContribution("gcc_kw", salary(25_000, 3_000, 1_000, 1_000), ctx);
  assert.equal(p.base, aed(30_000));
  assert.equal(p.employer, aed(3_300));
  const extra = Math.round(Math.min(aed(30_000), Math.round(1_500 * CAP_RATE_AED.KWD * R)) * 0.025);
  assert.equal(p.employee, Math.round(aed(30_000) * 0.075) + extra);
  const big = pensionContribution("gcc_kw", salary(60_000), ctx);
  assert.equal(big.base, Math.round(2_750 * CAP_RATE_AED.KWD * R));
});

test("GCC Bahrain (SIO): employee 7%; employer 15% in 2026 but never above the UAE-national employer share", () => {
  // AED 25,000 ≥ 20,000: UAE-national employer share is 15% → Bahrain's 15% fits
  const hi = pensionContribution("gcc_bh", salary(20_000, 3_000, 1_000, 1_000), { joinDate: "2024-06-01", period: "2026-06" });
  assert.deepEqual([hi.employee, hi.employer], [aed(1_750), aed(3_750)]);
  // 2027 steps to 16%: employer limited to 15%, the extra 1% shifts to the employee
  const y27 = pensionContribution("gcc_bh", salary(20_000, 3_000, 1_000, 1_000), { joinDate: "2024-06-01", period: "2027-02" });
  assert.deepEqual([y27.employee, y27.employer], [aed(1_750 + 250), aed(3_750)]);
  // AED 15,000 < 20,000: UAE-national share is 12.5% → 2.5 points shift to the employee
  const lo = pensionContribution("gcc_bh", salary(12_000, 2_000, 500, 500), { joinDate: "2024-06-01", period: "2026-06" });
  assert.equal(lo.employer, aed(1_875));
  assert.equal(lo.employee, Math.round(aed(15_000) * 0.07) + Math.round(aed(15_000) * (0.15 - 0.125)));
});

test("GCC Oman (SPF): 7.5% + 11% on total salary, capped at OMR 3,000", () => {
  const p = pensionContribution("gcc_om", salary(14_000, 4_000, 1_000, 1_000), ctx);
  assert.equal(p.base, aed(20_000));
  assert.deepEqual([p.employee, p.employer], [aed(1_500), aed(2_200)]);
  const big = pensionContribution("gcc_om", salary(40_000), ctx);
  assert.equal(big.base, Math.round(3_000 * CAP_RATE_AED.OMR * R));
});

test("GCC Qatar (GRSIA): 7% + 14% on basic + housing (housing up to QAR 6,000), employer limited to 12.5% below AED 20,000", () => {
  const housingCap = Math.round(6_000 * CAP_RATE_AED.QAR * R);
  const hi = pensionContribution("gcc_qa", salary(15_000, 8_000, 1_000, 0), ctx);
  assert.equal(hi.base, aed(15_000) + housingCap);
  assert.equal(hi.employer, Math.round(hi.base * 0.14)); // base ≥ AED 20,000 → UAE ceiling 15%
  assert.equal(hi.employee, Math.round(hi.base * 0.07));
  const lo = pensionContribution("gcc_qa", salary(8_000, 3_000), ctx);
  assert.equal(lo.base, aed(11_000));
  assert.equal(lo.employer, Math.round(aed(11_000) * 0.125));
  assert.equal(lo.employee, Math.round(aed(11_000) * 0.07) + Math.round(aed(11_000) * (0.14 - 0.125)));
});

test("UAE payslip with ADPF / GCC scheme: pension lines post to the shared pension accounts and gratuity follows the scheme", () => {
  const input = { components: { basic: aed(30_000), housing: aed(8_000), transport: aed(2_000), other: 0 }, daysInMonth: 30, paidDays: 30, serviceDaysAtPeriodEnd: 800, employedDays: 30 };
  const adpf = computeUaePayroll({ ...input, uaeNational: true, pensionScheme: "adpf", joinDate: "2024-01-01", period: "2026-06" });
  assert.equal(adpf.pensionEmployee, aed(4_400));
  assert.equal(adpf.pensionEmployer, aed(6_000));
  assert.equal(adpf.gratuityAccrual, 0);
  const ded = adpf.breakdown.deductions.find((d) => d.code === "pension")!;
  assert.equal(ded.account, "pension_payable");
  assert.equal(ded.scheme, "adpf");
  assert.match(ded.label, /ADPF/);
  const er = adpf.breakdown.employer.find((e) => e.code === "pension_employer")!;
  assert.deepEqual([er.expenseAccount, er.liabilityAccount, er.amount], ["employer_contrib", "pension_payable", aed(6_000)]);
  assert.deepEqual(adpf.breakdown.pension, { scheme: "adpf", base: aed(40_000), employee: aed(4_400), employer: aed(6_000) });
  assert.equal(adpf.net, adpf.gross - aed(4_400));
  assert.equal(adpf.employerCost, adpf.gross + aed(6_000));

  // Saudi national: GOSI deductions, no UAE gratuity accrual
  const sa = computeUaePayroll({ ...input, uaeNational: false, pensionScheme: "gcc_sa", gratuityEligible: false, joinDate: "2024-01-01", period: "2026-06" });
  assert.equal(sa.pensionEmployee, aed(3_420)); // 9% × (30,000 + 8,000)
  assert.equal(sa.gratuityAccrual, 0);
  assert.equal(sa.breakdown.deductions[0].scheme, "gcc_sa");

  // Expat with no scheme keeps gratuity accrual and no pension lines
  const expat = computeUaePayroll({ ...input, uaeNational: false });
  assert.equal(expat.pensionEmployee, 0);
  assert.ok(expat.gratuityAccrual > 0);
  assert.equal(expat.breakdown.pension, undefined);
});

test("regime comparison for an employee: old regime wins only with enough rent / deductions", () => {
  const none = compareRegimes({ fy: 2026, annualCtc: 18 * L, pfEnrolled: true, metro: true, dob: null, decl: EMPTY_DECLARATION });
  assert.equal(none.better, "new");
  assert.equal(none.new.totalTax / R, 150_800);
  const heavy = compareRegimes({ fy: 2026, annualCtc: 18 * L, pfEnrolled: true, metro: true, dob: null, decl: decl({ rentPaid: 4 * L, sec80C: 1_50_000 * R, nps1B: 50_000 * R, health80DSelf: 25_000 * R, health80DParents: 50_000 * R, parentsSenior: true, homeLoanInterest: 2 * L }) });
  assert.equal(heavy.better, "old");
  assert.ok(heavy.old.totalTax < heavy.new.totalTax);
});
