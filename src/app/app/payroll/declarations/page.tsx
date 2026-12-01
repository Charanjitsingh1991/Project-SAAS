import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { and, eq, ne, sql } from "drizzle-orm";
import { ActionForm, Input, SubmitButton } from "@/components/app/forms";
import { Badge, Card, EmptyState, PageHeader, Stat, Table, Td, Th, type Tone } from "@/components/app/ui";
import { db, schema } from "@/db";
import { formatDate, formatMoney, todayYmd } from "@/lib/format";
import { STATUS_LABEL, parseAmounts, totalClaimed, windowState } from "@/lib/payroll-declarations";
import { loadDeclarations, loadWindow } from "@/lib/payroll-tax-data";
import { fyLabel, fyOf } from "@/lib/statutory-in";
import { canUseModule, planModules, requireWorkspace } from "@/lib/tenancy";
import { payrollTabs } from "../tabs";
import { saveWindow } from "./actions";

export const metadata: Metadata = { title: "Investment declarations" };

const TONE: Record<string, Tone> = { declared: "butter", proof_submitted: "sky", verified: "mint" };

export default async function DeclarationsPage(props: PageProps<"/app/payroll/declarations">) {
  const ws = await requireWorkspace();
  if (ws.org.country !== "IN") notFound();
  const hr = canUseModule(ws, "payroll");
  const today = todayYmd();
  const current = fyOf(today);
  const { fy: rawFy } = await props.searchParams;
  const parsed = Number(Array.isArray(rawFy) ? rawFy[0] : rawFy);
  const fy = Number.isInteger(parsed) && parsed >= 2024 && parsed <= 2100 ? parsed : current;

  if (!hr) {
    if (!planModules(ws).includes("payroll")) notFound();
    // Employees go straight to their own declaration.
    const [me] = await db
      .select({ id: schema.employees.id })
      .from(schema.employees)
      .where(and(eq(schema.employees.orgId, ws.org.id), eq(schema.employees.userId, ws.user.id)))
      .limit(1);
    if (!me) {
      return (
        <>
          <PageHeader title="Investment declarations" />
          <Card>
            <EmptyState title="No employee record is linked to your login">Ask HR to link your email to your employee profile so you can declare investments.</EmptyState>
          </Card>
        </>
      );
    }
    redirect(`/app/payroll/declarations/${me.id}?fy=${fy}`);
  }

  const m = (n: number) => formatMoney(n, ws.org.currency);
  const [emps, decls, window] = await Promise.all([
    db
      .select({ id: schema.employees.id, name: schema.employees.name, code: schema.employees.code, designation: schema.employees.designation })
      .from(schema.employees)
      .where(and(eq(schema.employees.orgId, ws.org.id), ne(schema.employees.status, "exited"), sql`${schema.employees.annualCtc} > 0`))
      .orderBy(schema.employees.code),
    loadDeclarations(ws.org.id, fy),
    loadWindow(ws.org.id, fy),
  ]);
  const state = windowState(window, today);
  const rows = emps.map((e) => ({ e, d: decls.get(e.id) ?? null }));
  const count = (s: string) => rows.filter((r) => r.d?.status === s).length;
  const oldRegime = rows.filter((r) => r.d?.regime === "old").length;

  return (
    <>
      <PageHeader
        title="Investment declarations"
        description={`Employees choose a tax regime and declare investments for FY ${fyLabel(fy)}. Monthly TDS follows the choice; verified amounts replace declared ones once proofs are checked.`}
        tabs={payrollTabs(ws.org.country, "declarations")}
      />
      <div className="mb-4 flex gap-4 text-sm">
        {[current - 1, current, current + 1].map((y) => (
          <Link key={y} href={`/app/payroll/declarations?fy=${y}`} className={y === fy ? "font-semibold underline underline-offset-4" : "text-ink-soft underline-offset-4 hover:underline"}>
            FY {fyLabel(y)}
          </Link>
        ))}
      </div>

      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Old regime" value={oldRegime} hint={`${rows.length - oldRegime} on the new regime`} tone="peach" />
        <Stat label="Declared" value={count("declared")} hint="Awaiting proofs" tone="butter" />
        <Stat label="Proofs submitted" value={count("proof_submitted")} hint="Awaiting HR verification" tone="sky" />
        <Stat label="Verified" value={count("verified")} hint={`${rows.filter((r) => !r.d).length} with no declaration`} tone="mint" />
      </div>

      <Card title="Windows" className="mb-6">
        <p className="mb-3 text-sm text-ink-soft">
          Declarations are {state.declareOpen ? <b className="text-ink">open</b> : "closed"} · proofs are {state.proofOpen ? <b className="text-ink">open</b> : state.proofClosed ? "closed — months after the deadline use verified amounts only" : "not open yet"}. HR can always edit and verify.
        </p>
        <ActionForm action={saveWindow} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5" resetOnSuccess={false}>
          <input type="hidden" name="fy" value={fy} />
          <Input label="Declarations open" name="declareFrom" type="date" defaultValue={window.declareFrom} required />
          <Input label="Declarations close" name="declareTo" type="date" defaultValue={window.declareTo} required />
          <Input label="Proofs open" name="proofFrom" type="date" defaultValue={window.proofFrom} required />
          <Input label="Proof deadline" name="proofTo" type="date" defaultValue={window.proofTo} required />
          <div className="pt-[22px]">
            <SubmitButton variant="outline">Save windows</SubmitButton>
          </div>
        </ActionForm>
      </Card>

      <Card title={`FY ${fyLabel(fy)}`}>
        {rows.length === 0 ? (
          <EmptyState title="No employees on payroll yet" />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Employee</Th>
                <Th>Regime</Th>
                <Th>Status</Th>
                <Th className="text-right">Declared</Th>
                <Th className="text-right">Verified</Th>
                <Th>Updated</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {rows.map(({ e, d }) => (
                <tr key={e.id}>
                  <Td>
                    <p className="font-medium">{e.name}</p>
                    <p className="font-mono text-xs text-ink-mute">{e.code}</p>
                  </Td>
                  <Td className="capitalize">{d?.regime ?? "new"}{!d && <span className="ml-1 text-xs text-ink-mute">(default)</span>}</Td>
                  <Td>{d ? <Badge tone={TONE[d.status]}>{STATUS_LABEL[d.status]}</Badge> : <span className="text-sm text-ink-mute">Not declared</span>}</Td>
                  <Td className="text-right tabular-nums">{d ? m(totalClaimed(parseAmounts(d.declared))) : "—"}</Td>
                  <Td className="text-right tabular-nums">{d?.status === "verified" ? m(totalClaimed(parseAmounts(d.verified))) : "—"}</Td>
                  <Td>{d ? formatDate(d.updatedAt) : "—"}</Td>
                  <Td className="text-right">
                    <Link href={`/app/payroll/declarations/${e.id}?fy=${fy}`} className="text-sm font-medium underline-offset-4 hover:underline">
                      {d ? "Review" : "Open"}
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
