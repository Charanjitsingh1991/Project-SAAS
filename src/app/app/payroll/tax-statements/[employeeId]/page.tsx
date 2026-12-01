import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { statutoryOf } from "@/lib/countries";
import { todayYmd } from "@/lib/format";
import { panFromGstin } from "@/lib/payroll-form16";
import { loadForm16s } from "@/lib/payroll-tax-data";
import { fyOf } from "@/lib/statutory-in";
import { canUseModule, planModules, requireWorkspace } from "@/lib/tenancy";
import { PrintButton } from "../../print-button";
import { Form16Document } from "../form16-document";

export const metadata: Metadata = { title: "Form 16 / Form 130" };

export default async function TaxStatementPage(props: PageProps<"/app/payroll/tax-statements/[employeeId]">) {
  const ws = await requireWorkspace();
  if (ws.org.country !== "IN") notFound();
  const { employeeId } = await props.params;
  const { fy: rawFy } = await props.searchParams;
  const empId = Number(employeeId);
  if (!Number.isInteger(empId)) notFound();
  const today = todayYmd();
  const parsed = Number(Array.isArray(rawFy) ? rawFy[0] : rawFy);
  const fy = Number.isInteger(parsed) && parsed >= 2000 && parsed <= 2100 ? parsed : fyOf(today);

  const [emp] = await db
    .select()
    .from(schema.employees)
    .where(and(eq(schema.employees.id, empId), eq(schema.employees.orgId, ws.org.id)))
    .limit(1);
  if (!emp) notFound();
  // Payroll roles see everyone; an employee sees only their own certificate.
  const hr = canUseModule(ws, "payroll");
  if (!hr && (!(emp.userId != null && emp.userId === ws.user.id) || !planModules(ws).includes("payroll"))) notFound();

  const [entry] = await loadForm16s(ws.org.id, fy, today, [emp.id]);
  const st = statutoryOf(ws.org);
  const party = {
    org: { name: ws.org.name, address: ws.org.address, tan: st.tan ?? null, pan: st.pan ?? panFromGstin(ws.org.gstin) },
    employee: { name: emp.name, code: emp.code, pan: emp.pan, designation: emp.designation },
  };

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-4 flex items-center justify-between print:hidden">
        {hr ? (
          <Link href={`/app/payroll/tax-statements?fy=${fy}`} className="text-sm text-ink-soft underline-offset-4 hover:underline">
            ← Back
          </Link>
        ) : (
          <span />
        )}
        <PrintButton />
      </div>
      {entry ? (
        <Form16Document form={entry.form} party={party} currency={ws.org.currency} />
      ) : (
        <article className="rounded-[20px] border border-line bg-card p-8">
          <h1 className="text-xl font-semibold">{emp.name}</h1>
          <p className="mt-2 text-sm text-ink-soft">No paid payroll runs for this employee in the selected financial year, so there is nothing to certify yet.</p>
        </article>
      )}
    </div>
  );
}
