import "server-only";
import { and, eq, gte, inArray, lt, lte, ne, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { defaultWindow, effectiveDeclaration, type DeclarationRecord, type DeclarationWindow } from "@/lib/payroll-declarations";
import type { PayrollTaxInput } from "@/lib/payroll";
import { buildForm16, type Form16 } from "@/lib/payroll-form16";
import { ageCategory, fyOfPeriod } from "@/lib/payroll-tax-in";
import { parseBreakdown } from "@/lib/payroll-types";
import { legacyBreakdown } from "@/lib/posting";
import { fyPeriods } from "@/lib/statutory-in";

type DeclRow = typeof schema.taxDeclarations.$inferSelect;

export async function loadWindow(orgId: number, fy: number): Promise<DeclarationWindow> {
  const [w] = await db
    .select()
    .from(schema.taxDeclarationWindows)
    .where(and(eq(schema.taxDeclarationWindows.orgId, orgId), eq(schema.taxDeclarationWindows.fy, fy)))
    .limit(1);
  return w ? { declareFrom: w.declareFrom, declareTo: w.declareTo, proofFrom: w.proofFrom, proofTo: w.proofTo } : defaultWindow(fy);
}

export async function loadDeclarations(orgId: number, fy: number, employeeIds?: number[]) {
  const rows = await db
    .select()
    .from(schema.taxDeclarations)
    .where(and(eq(schema.taxDeclarations.orgId, orgId), eq(schema.taxDeclarations.fy, fy)));
  const set = employeeIds ? new Set(employeeIds) : null;
  return new Map<number, DeclRow>(rows.filter((r) => !set || set.has(r.employeeId)).map((r) => [r.employeeId, r]));
}

const monthIndex = (period: string) => Number(period.slice(0, 4)) * 12 + Number(period.slice(5, 7));

const asRecord = (r: DeclRow | undefined): DeclarationRecord | null => (r ? { regime: r.regime, status: r.status, declared: r.declared, verified: r.verified } : null);

/**
 * Per-employee tax inputs for a payroll month: regime, effective declaration and earlier months of the same FY
 * (payslips of other runs with an earlier period). `excludeRunId` keeps a run from counting itself.
 */
export async function loadIndiaTaxInputs(
  orgId: number,
  period: string,
  emps: { id: number; dob: string | null; joinDate: string }[],
  excludeRunId?: number,
): Promise<Map<number, PayrollTaxInput>> {
  const out = new Map<number, PayrollTaxInput>();
  if (!emps.length) return out;
  const fy = fyOfPeriod(period);
  const ids = emps.map((e) => e.id);
  const [window, decls, ytdRows] = await Promise.all([
    loadWindow(orgId, fy),
    loadDeclarations(orgId, fy, ids),
    db
      .select({
        employeeId: schema.payslips.employeeId,
        gross: sql<number>`coalesce(sum(${schema.payslips.gross}), 0)`,
        basic: sql<number>`coalesce(sum(${schema.payslips.basic}), 0)`,
        hra: sql<number>`coalesce(sum(${schema.payslips.hra}), 0)`,
        pf: sql<number>`coalesce(sum(${schema.payslips.pfEmployee}), 0)`,
        pt: sql<number>`coalesce(sum(${schema.payslips.professionalTax}), 0)`,
        tds: sql<number>`coalesce(sum(${schema.payslips.tds}), 0)`,
        n: sql<number>`count(*)`,
      })
      .from(schema.payslips)
      .innerJoin(schema.payrollRuns, eq(schema.payslips.runId, schema.payrollRuns.id))
      .where(
        and(
          eq(schema.payslips.orgId, orgId),
          eq(schema.payrollRuns.orgId, orgId),
          inArray(schema.payslips.employeeId, ids),
          gte(schema.payrollRuns.period, fyPeriods(fy)[0]),
          lt(schema.payrollRuns.period, period),
          excludeRunId ? ne(schema.payrollRuns.id, excludeRunId) : undefined,
        ),
      )
      .groupBy(schema.payslips.employeeId),
  ]);
  const ytd = new Map(ytdRows.map((r) => [r.employeeId, r]));
  for (const e of emps) {
    const y = ytd.get(e.id);
    const { regime, decl } = effectiveDeclaration(asRecord(decls.get(e.id)), period, window);
    // Employed months of the FY before this period, less those with a payslip here, are months payroll never saw.
    const start = e.joinDate.slice(0, 7) > fyPeriods(fy)[0] ? e.joinDate.slice(0, 7) : fyPeriods(fy)[0];
    const prior = Math.max(0, monthIndex(period) - monthIndex(start));
    const ytdMonths = Number(y?.n ?? 0);
    out.set(e.id, {
      period,
      regime,
      age: ageCategory(e.dob, fy),
      decl,
      ytd: { gross: Number(y?.gross ?? 0), basic: Number(y?.basic ?? 0), hra: Number(y?.hra ?? 0), pf: Number(y?.pf ?? 0), pt: Number(y?.pt ?? 0), tds: Number(y?.tds ?? 0) },
      ytdMonths,
      gapMonths: Math.max(0, prior - ytdMonths),
    });
  }
  return out;
}

export type Form16Entry = {
  employee: typeof schema.employees.$inferSelect;
  form: Form16;
  declaration: DeclRow | null;
};

/** Form 16 figures for employees with paid payslips in the FY (all of them, or just the ids given). */
export async function loadForm16s(orgId: number, fy: number, today: string, employeeIds?: number[]): Promise<Form16Entry[]> {
  const periods = fyPeriods(fy);
  const [rows, window, decls] = await Promise.all([
    db
      .select({ p: schema.payslips, period: schema.payrollRuns.period, e: schema.employees })
      .from(schema.payslips)
      .innerJoin(schema.payrollRuns, eq(schema.payslips.runId, schema.payrollRuns.id))
      .innerJoin(schema.employees, eq(schema.payslips.employeeId, schema.employees.id))
      .where(
        and(
          eq(schema.payslips.orgId, orgId),
          eq(schema.payrollRuns.orgId, orgId),
          eq(schema.employees.orgId, orgId),
          eq(schema.payrollRuns.status, "paid"),
          gte(schema.payrollRuns.period, periods[0]),
          lte(schema.payrollRuns.period, periods[11]),
          employeeIds ? inArray(schema.payslips.employeeId, employeeIds) : undefined,
        ),
      ),
    loadWindow(orgId, fy),
    loadDeclarations(orgId, fy, employeeIds),
  ]);
  const byEmp = new Map<number, { employee: (typeof rows)[number]["e"]; slips: { period: string; gross: number; breakdown: ReturnType<typeof legacyBreakdown> }[] }>();
  for (const r of rows) {
    const g = byEmp.get(r.e.id) ?? { employee: r.e, slips: [] };
    g.slips.push({ period: r.period, gross: r.p.gross, breakdown: parseBreakdown(r.p.breakdown) ?? legacyBreakdown(r.p) });
    byEmp.set(r.e.id, g);
  }
  return [...byEmp.values()]
    .sort((a, b) => a.employee.code.localeCompare(b.employee.code))
    .map(({ employee, slips }) => {
      const declaration = decls.get(employee.id) ?? null;
      return {
        employee,
        declaration,
        form: buildForm16({ fy, slips, declaration: asRecord(declaration ?? undefined), window, dob: employee.dob, metro: employee.metro, today }),
      };
    });
}
