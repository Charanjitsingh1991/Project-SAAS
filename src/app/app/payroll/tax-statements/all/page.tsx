import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { statutoryOf } from "@/lib/countries";
import { todayYmd } from "@/lib/format";
import { panFromGstin } from "@/lib/payroll-form16";
import { loadForm16s } from "@/lib/payroll-tax-data";
import { fyLabel, fyOf } from "@/lib/statutory-in";
import { requireWorkspace } from "@/lib/tenancy";
import { PrintButton } from "../../print-button";
import { Form16Document } from "../form16-document";

export const metadata: Metadata = { title: "Form 16 / Form 130 — all employees" };

/** Every employee's certificate on its own printed page (print the page or save it as one PDF). */
export default async function AllTaxStatementsPage(props: PageProps<"/app/payroll/tax-statements/all">) {
  const ws = await requireWorkspace({ module: "payroll" });
  if (ws.org.country !== "IN") notFound();
  const today = todayYmd();
  const { fy: rawFy } = await props.searchParams;
  const parsed = Number(Array.isArray(rawFy) ? rawFy[0] : rawFy);
  const fy = Number.isInteger(parsed) && parsed >= 2000 && parsed <= 2100 ? parsed : fyOf(today);

  const entries = await loadForm16s(ws.org.id, fy, today);
  const st = statutoryOf(ws.org);
  const org = { name: ws.org.name, address: ws.org.address, tan: st.tan ?? null, pan: st.pan ?? panFromGstin(ws.org.gstin) };

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-4 flex items-center justify-between print:hidden">
        <Link href={`/app/payroll/tax-statements?fy=${fy}`} className="text-sm text-ink-soft underline-offset-4 hover:underline">
          ← Back
        </Link>
        <div className="flex items-center gap-3">
          <span className="text-sm text-ink-soft">
            {entries.length} certificate{entries.length === 1 ? "" : "s"} · FY {fyLabel(fy)}
          </span>
          <PrintButton />
        </div>
      </div>
      {entries.length === 0 ? (
        <article className="rounded-[20px] border border-line bg-card p-8 text-sm text-ink-soft">No paid payroll runs in this financial year yet.</article>
      ) : (
        <div className="space-y-6 print:space-y-0">
          {entries.map((e, i) => (
            <Form16Document
              key={e.employee.id}
              form={e.form}
              party={{ org, employee: { name: e.employee.name, code: e.employee.code, pan: e.employee.pan, designation: e.employee.designation } }}
              currency={ws.org.currency}
              pageBreak={i < entries.length - 1}
            />
          ))}
        </div>
      )}
    </div>
  );
}
