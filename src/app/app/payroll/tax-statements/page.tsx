import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, Card, EmptyState, PageHeader, Table, Td, Th } from "@/components/app/ui";
import { formatMoney, todayYmd } from "@/lib/format";
import { form16Names } from "@/lib/payroll-form16";
import { loadForm16s } from "@/lib/payroll-tax-data";
import { fyLabel, fyOf } from "@/lib/statutory-in";
import { packFor, requireWorkspace } from "@/lib/tenancy";
import { payrollTabs } from "../tabs";

export const metadata: Metadata = { title: "Form 16 / Form 130" };

export default async function TaxStatementsPage(props: PageProps<"/app/payroll/tax-statements">) {
  const ws = await requireWorkspace({ module: "payroll" });
  if (packFor(ws).code !== "IN") notFound();
  const { fy: rawFy } = await props.searchParams;
  const today = todayYmd();
  const current = fyOf(today);
  const parsed = Number(Array.isArray(rawFy) ? rawFy[0] : rawFy);
  const fy = Number.isInteger(parsed) && parsed >= 2000 && parsed <= 2100 ? parsed : current;
  const cur = ws.org.currency;
  const names = form16Names(fy);
  const entries = await loadForm16s(ws.org.id, fy, today);

  return (
    <>
      <PageHeader
        title={`${names.formName} — salary TDS certificates`}
        description={`Part A summary and Part B computation for FY ${fyLabel(fy)} (April–March), built from paid payroll runs with each employee's tax regime and verified declarations. Reference copies — download the official Part A from TRACES.`}
        tabs={payrollTabs(ws.org.country, "tax")}
        actions={
          entries.length > 0 ? (
            <Link href={`/app/payroll/tax-statements/all?fy=${fy}`} className="inline-flex h-10 items-center rounded-full bg-ink px-5 text-sm font-medium text-paper hover:bg-ink/85">
              View / print all
            </Link>
          ) : undefined
        }
      />
      <div className="mb-4 flex gap-4 text-sm">
        {[current - 2, current - 1, current].map((y) => (
          <Link key={y} href={`/app/payroll/tax-statements?fy=${y}`} className={y === fy ? "font-semibold underline underline-offset-4" : "text-ink-soft underline-offset-4 hover:underline"}>
            FY {fyLabel(y)}
          </Link>
        ))}
      </div>
      <Card title={`FY ${fyLabel(fy)}`}>
        {entries.length === 0 ? (
          <EmptyState title="No paid payroll runs in this financial year">Certificates appear once runs are marked paid.</EmptyState>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Employee</Th>
                <Th>Regime</Th>
                <Th className="text-right">Months paid</Th>
                <Th className="text-right">Gross salary</Th>
                <Th className="text-right">Taxable income</Th>
                <Th className="text-right">Tax payable</Th>
                <Th className="text-right">TDS deducted</Th>
                <Th className="text-right">Balance</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {entries.map(({ employee, form }) => (
                <tr key={employee.id}>
                  <Td className="font-medium">
                    {employee.name} <span className="font-mono text-xs text-ink-mute">{employee.code}</span>
                    {!employee.pan && <Badge tone="rose">No PAN</Badge>}
                  </Td>
                  <Td className="capitalize">{form.regime}</Td>
                  <Td className="text-right tabular-nums">{form.months.length}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(form.tax.grossSalary, cur)}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(form.tax.taxableIncome, cur)}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(form.tax.totalTax, cur)}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(form.tdsDeducted, cur)}</Td>
                  <Td className="text-right tabular-nums">{form.balance === 0 ? "—" : form.provisional ? "Provisional" : `${formatMoney(Math.abs(form.balance), cur)} ${form.balance > 0 ? "due" : "refund"}`}</Td>
                  <Td className="text-right">
                    <Link href={`/app/payroll/tax-statements/${employee.id}?fy=${fy}`} className="text-sm font-medium underline-offset-4 hover:underline">
                      View
                    </Link>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
