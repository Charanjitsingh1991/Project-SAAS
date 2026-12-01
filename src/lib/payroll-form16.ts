/**
 * Form 16 / Form 130 (salary TDS certificate) figures for one employee and financial year. Pure; paise.
 * Part B is rebuilt from paid payslips with the employee's regime and verified declarations; the official Part A is issued
 * only through TRACES, so the Part A here is a summary of what payroll deducted.
 */
import { effectiveDeclaration, type DeclarationRecord, type DeclarationWindow } from "./payroll-declarations";
import { computeAnnualTax, ageCategory, type AnnualTax, type Regime } from "./payroll-tax-in";
import { REIMBURSEMENT_CODE, type PayslipBreakdown } from "./payroll-types";

export type Form16Slip = { period: string; gross: number; breakdown: PayslipBreakdown };

export const QUARTERS = [
  { key: "Q1", label: "Q1 (Apr–Jun)", months: [4, 5, 6] },
  { key: "Q2", label: "Q2 (Jul–Sep)", months: [7, 8, 9] },
  { key: "Q3", label: "Q3 (Oct–Dec)", months: [10, 11, 12] },
  { key: "Q4", label: "Q4 (Jan–Mar)", months: [1, 2, 3] },
] as const;

export type Form16 = {
  fy: number;
  /** Form 16 for FY 2025-26 and earlier; Form 130 from tax year 2026-27 (Income-tax Act 2025). */
  formName: string;
  yearLabel: string; // "Assessment year 2026-27" / "Tax year 2026-27"
  note: string;
  regime: Regime;
  provisional: boolean;
  months: { period: string; gross: number; tds: number }[];
  quarters: { key: string; label: string; paid: number; tds: number }[];
  components: { code: string; label: string; amount: number }[];
  employeePf: number;
  tax: AnnualTax;
  tdsDeducted: number;
  /** Tax payable on total income less TDS: positive = further tax due, negative = refundable. */
  balance: number;
  declarationStatus: DeclarationRecord["status"] | null;
};

const sumCode = (lines: { code: string; amount: number }[], code: string) => lines.filter((l) => l.code === code).reduce((s, l) => s + l.amount, 0);
const lakhLabel = (y: number) => `${y}-${String((y + 1) % 100).padStart(2, "0")}`;

export function form16Names(fy: number) {
  return fy >= 2026
    ? { formName: "Form 130", yearLabel: `Tax year ${lakhLabel(fy)}`, note: "Form 130 is the salary TDS certificate under section 395(4)(b) of the Income-tax Act 2025 (successor to Form 16)." }
    : { formName: "Form 16", yearLabel: `Assessment year ${lakhLabel(fy + 1)}`, note: "Form 16 is the salary TDS certificate under section 203 of the Income-tax Act 1961." };
}

export function buildForm16(a: {
  fy: number;
  slips: Form16Slip[];
  declaration: DeclarationRecord | null;
  window: DeclarationWindow;
  dob: string | null;
  metro: boolean;
  today: string;
}): Form16 {
  const slips = [...a.slips].sort((x, y) => x.period.localeCompare(y.period));
  const comp = new Map<string, { code: string; label: string; amount: number }>();
  for (const s of slips) {
    for (const l of s.breakdown.earnings) {
      if (l.code === REIMBURSEMENT_CODE) continue;
      const c = comp.get(l.code) ?? { code: l.code, label: l.label, amount: 0 };
      c.amount += l.amount;
      comp.set(l.code, c);
    }
  }
  const components = [...comp.values()];
  const grossSalary = components.reduce((s, c) => s + c.amount, 0);
  const all = slips.flatMap((s) => s.breakdown.deductions);
  const employeePf = sumCode(all, "pf");

  // Year-end view: the March period decides whether unverified claims still count.
  const { regime, decl } = effectiveDeclaration(a.declaration, `${a.fy + 1}-03`, a.window);
  const tax = computeAnnualTax({
    fy: a.fy,
    regime,
    age: ageCategory(a.dob, a.fy),
    grossSalary,
    basicDa: comp.get("basic")?.amount ?? 0,
    hraReceived: comp.get("hra")?.amount ?? 0,
    epf: employeePf,
    professionalTax: sumCode(all, "pt"),
    decl,
    metro: a.metro,
  });

  const months = slips.map((s) => ({ period: s.period, gross: s.gross, tds: sumCode(s.breakdown.deductions, "tds") }));
  const quarters = QUARTERS.map((q) => {
    const inQ = months.filter((m) => (q.months as readonly number[]).includes(Number(m.period.slice(5, 7))));
    return { key: q.key, label: q.label, paid: inQ.reduce((s, m) => s + m.gross, 0), tds: inQ.reduce((s, m) => s + m.tds, 0) };
  });
  const tdsDeducted = months.reduce((s, m) => s + m.tds, 0);
  return {
    fy: a.fy,
    ...form16Names(a.fy),
    regime,
    provisional: a.today <= `${a.fy + 1}-03-31`,
    months,
    quarters,
    components,
    employeePf,
    tax,
    tdsDeducted,
    balance: tax.totalTax - tdsDeducted,
    declarationStatus: a.declaration?.status ?? null,
  };
}

/** PAN is characters 3–12 of a GSTIN. */
export const panFromGstin = (gstin: string | null | undefined) => (gstin && /^\d{2}[A-Z]{5}\d{4}[A-Z]/.test(gstin) ? gstin.slice(2, 12) : null);
