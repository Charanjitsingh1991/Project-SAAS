import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { desc, eq } from "drizzle-orm";
import { Card, EmptyState, PageHeader, Stat, StatusBadge, Table, Td, Th } from "@/components/app/ui";
import { db, schema } from "@/db";
import { formatMoney, formatPeriod } from "@/lib/format";
import { PERIOD_RE } from "@/lib/payroll-data";
import { loadPensionReport } from "@/lib/payroll-pension-data";
import { packFor, requireWorkspace } from "@/lib/tenancy";
import { payrollTabs } from "../tabs";

export const metadata: Metadata = { title: "Pension contributions" };

export default async function PensionReportPage(props: PageProps<"/app/payroll/pension-report">) {
  const ws = await requireWorkspace({ module: "payroll" });
  if (packFor(ws).code !== "AE") notFound();
  const m = (n: number) => formatMoney(n, ws.org.currency, { decimals: true });

  const runs = await db
    .select({ id: schema.payrollRuns.id, period: schema.payrollRuns.period, status: schema.payrollRuns.status })
    .from(schema.payrollRuns)
    .where(eq(schema.payrollRuns.orgId, ws.org.id))
    .orderBy(desc(schema.payrollRuns.period));
  const { period: rawPeriod } = await props.searchParams;
  const asked = Array.isArray(rawPeriod) ? rawPeriod[0] : rawPeriod;
  const period = asked && PERIOD_RE.test(asked) && runs.some((r) => r.period === asked) ? asked : (runs.find((r) => r.status !== "draft") ?? runs[0])?.period;
  const data = period ? await loadPensionReport(ws.org.id, period) : null;

  return (
    <>
      <PageHeader
        title="Pension contributions"
        description="Monthly employee and employer contributions per scheme — GPSSA, Abu Dhabi Pension Fund and GCC home-country schemes — from the payslips of a run. Use it to prepare the contribution submissions to each authority."
        tabs={payrollTabs(ws.org.country, "pension")}
        actions={
          data && data.report.schemes.length > 0 ? (
            <a href={`/api/payroll/pension-report?period=${data.run.period}`} className="inline-flex h-10 items-center rounded-full border border-line px-5 text-sm font-medium hover:bg-paper">
              Download CSV (all schemes)
            </a>
          ) : undefined
        }
      />
      {runs.length === 0 || !data ? (
        <Card>
          <EmptyState title="No payroll runs yet">Create a run to see pension contributions.</EmptyState>
        </Card>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap gap-3 text-sm">
            {runs.slice(0, 12).map((r) => (
              <Link key={r.id} href={`/app/payroll/pension-report?period=${r.period}`} className={r.period === period ? "font-semibold underline underline-offset-4" : "text-ink-soft underline-offset-4 hover:underline"}>
                {formatPeriod(r.period)}
              </Link>
            ))}
          </div>
          <div className="mb-6 grid gap-4 sm:grid-cols-3">
            <Stat label="Employee contributions" value={m(data.report.employee)} hint={`${formatPeriod(data.run.period)} run`} tone="mint" />
            <Stat label="Employer contributions" value={m(data.report.employer)} hint={<StatusBadge value={data.run.status} />} tone="sky" />
            <Stat label="Total to remit" value={m(data.report.total)} hint={`${data.report.schemes.length} scheme${data.report.schemes.length === 1 ? "" : "s"}`} tone="butter" />
          </div>
          {data.report.schemes.length === 0 ? (
            <Card>
              <EmptyState title="No pension contributions in this run">Contributions apply to UAE and GCC nationals; set a scheme per employee in Employee settings.</EmptyState>
            </Card>
          ) : (
            data.report.schemes.map((s) => (
              <Card
                key={s.scheme}
                title={s.label}
                className="mb-6"
                actions={
                  <a href={`/api/payroll/pension-report?period=${data.run.period}&scheme=${s.scheme}`} className="text-sm font-medium underline-offset-4 hover:underline">
                    Download CSV
                  </a>
                }
              >
                <Table>
                  <thead>
                    <tr>
                      <Th>Employee</Th>
                      <Th>Nationality</Th>
                      <Th className="text-right">Contribution salary</Th>
                      <Th className="text-right">Employee</Th>
                      <Th className="text-right">Employer</Th>
                      <Th className="text-right">Total</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.rows.map((r) => (
                      <tr key={r.employeeId}>
                        <Td>
                          <p className="font-medium">{r.name}</p>
                          <p className="font-mono text-xs text-ink-mute">{r.code}</p>
                        </Td>
                        <Td>{r.nationality ?? "—"}</Td>
                        <Td className="text-right tabular-nums">{r.base ? m(r.base) : "—"}</Td>
                        <Td className="text-right tabular-nums">{m(r.employee)}</Td>
                        <Td className="text-right tabular-nums">{m(r.employer)}</Td>
                        <Td className="text-right tabular-nums">{m(r.total)}</Td>
                      </tr>
                    ))}
                    <tr className="font-semibold">
                      <Td>Total</Td>
                      <Td />
                      <Td />
                      <Td className="text-right tabular-nums">{m(s.employee)}</Td>
                      <Td className="text-right tabular-nums">{m(s.employer)}</Td>
                      <Td className="text-right tabular-nums">{m(s.total)}</Td>
                    </tr>
                  </tbody>
                </Table>
              </Card>
            ))
          )}
          <p className="text-xs text-ink-mute">Estimates for review. Rates and salary caps follow the published GPSSA, ADPF and home-country rules; confirm against each authority&apos;s portal before remitting.</p>
        </>
      )}
    </>
  );
}
