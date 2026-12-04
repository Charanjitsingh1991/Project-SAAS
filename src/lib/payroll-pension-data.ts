import "server-only";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { buildPensionReport } from "@/lib/payroll-pension-report";
import { parseBreakdown } from "@/lib/payroll-types";

/** Pension contribution report for one payroll period of a workspace (any run status). */
export async function loadPensionReport(orgId: number, period: string) {
  const [run] = await db
    .select()
    .from(schema.payrollRuns)
    .where(and(eq(schema.payrollRuns.orgId, orgId), eq(schema.payrollRuns.period, period)))
    .limit(1);
  if (!run) return null;
  const rows = await db
    .select({ p: schema.payslips, e: schema.employees })
    .from(schema.payslips)
    .innerJoin(schema.employees, eq(schema.payslips.employeeId, schema.employees.id))
    .where(and(eq(schema.payslips.runId, run.id), eq(schema.payslips.orgId, orgId), eq(schema.employees.orgId, orgId)));
  const report = buildPensionReport(
    rows.map(({ p, e }) => ({
      employeeId: e.id,
      code: e.code,
      name: e.name,
      nationality: e.nationality,
      emiratesId: e.emiratesId,
      breakdown: parseBreakdown(p.breakdown),
      pensionEmployee: p.pensionEmployee,
      pensionEmployer: p.pensionEmployer,
    })),
  );
  return { run, report };
}
