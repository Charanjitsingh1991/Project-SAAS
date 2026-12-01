/** Monthly pension contribution report per scheme (UAE), built from payslip breakdowns. Pure; fils. */
import { PENSION_SCHEMES, PENSION_SCHEME_LABELS, isPensionScheme, type PensionScheme } from "./payroll-pension-ae";
import type { PayslipBreakdown } from "./payroll-types";

export type PensionReportSlip = {
  employeeId: number;
  code: string;
  name: string;
  nationality: string | null;
  emiratesId: string | null;
  breakdown: PayslipBreakdown | null;
  /** payslips.pension_employee / pension_employer, used for payslips created before scheme detail was stored. */
  pensionEmployee: number;
  pensionEmployer: number;
};

export type PensionReportRow = {
  employeeId: number;
  code: string;
  name: string;
  nationality: string | null;
  emiratesId: string | null;
  base: number;
  employee: number;
  employer: number;
  total: number;
};

export type PensionReportScheme = { scheme: PensionScheme; label: string; rows: PensionReportRow[]; employee: number; employer: number; total: number };

export function buildPensionReport(slips: PensionReportSlip[]): { schemes: PensionReportScheme[]; employee: number; employer: number; total: number } {
  const by = new Map<PensionScheme, PensionReportRow[]>();
  for (const s of slips) {
    const detail = s.breakdown?.pension;
    const employee = detail?.employee ?? s.pensionEmployee;
    const employer = detail?.employer ?? s.pensionEmployer;
    if (employee <= 0 && employer <= 0) continue;
    // Payslips from before ADPF / GCC support carry no scheme: they were GPSSA.
    const scheme: PensionScheme = isPensionScheme(detail?.scheme) ? detail.scheme : "gpssa";
    const list = by.get(scheme) ?? [];
    list.push({ employeeId: s.employeeId, code: s.code, name: s.name, nationality: s.nationality, emiratesId: s.emiratesId, base: detail?.base ?? 0, employee, employer, total: employee + employer });
    by.set(scheme, list);
  }
  const schemes = PENSION_SCHEMES.filter((k) => by.has(k)).map((scheme) => {
    const rows = by.get(scheme)!.sort((a, b) => a.code.localeCompare(b.code));
    const employee = rows.reduce((n, r) => n + r.employee, 0);
    const employer = rows.reduce((n, r) => n + r.employer, 0);
    return { scheme, label: PENSION_SCHEME_LABELS[scheme], rows, employee, employer, total: employee + employer };
  });
  const employee = schemes.reduce((n, s) => n + s.employee, 0);
  const employer = schemes.reduce((n, s) => n + s.employer, 0);
  return { schemes, employee, employer, total: employee + employer };
}

const cell = (v: string | number) => {
  const s = String(v);
  // Neutralise spreadsheet formulas in free text.
  const safe = /^[=+\-@]/.test(s) && typeof v === "string" ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const amount = (fils: number) => (fils / 100).toFixed(2);

export const PENSION_CSV_HEADERS = ["Scheme", "Employee code", "Name", "Nationality", "Emirates ID", "Contribution salary (AED)", "Employee contribution (AED)", "Employer contribution (AED)", "Total (AED)"];

/** CSV with one row per employee and a subtotal row per scheme. */
export function pensionReportCsv(period: string, schemes: PensionReportScheme[]) {
  const lines: string[] = [[`Pension contributions ${period}`].map(cell).join(",")];
  lines.push(PENSION_CSV_HEADERS.map(cell).join(","));
  for (const s of schemes) {
    for (const r of s.rows) {
      lines.push([s.label, r.code, r.name, r.nationality ?? "", r.emiratesId ?? "", r.base ? amount(r.base) : "", amount(r.employee), amount(r.employer), amount(r.total)].map(cell).join(","));
    }
    lines.push([`${s.label} — total`, "", "", "", "", "", amount(s.employee), amount(s.employer), amount(s.total)].map(cell).join(","));
  }
  return lines.join("\r\n") + "\r\n";
}
