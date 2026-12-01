import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { ActionForm, Input, Select, SubmitButton, Textarea } from "@/components/app/forms";
import { Badge, Card, PageHeader, Table, Td, Th, type Tone } from "@/components/app/ui";
import { db, schema } from "@/db";
import { formatDate, formatMoney, fromMinor, todayYmd } from "@/lib/format";
import {
  AMOUNT_FIELDS,
  STATUS_LABEL,
  compareRegimes,
  parseAmounts,
  parseDeclared,
  windowState,
} from "@/lib/payroll-declarations";
import { loadWindow } from "@/lib/payroll-tax-data";
import { taxYearConfig } from "@/lib/payroll-tax-in";
import { fyLabel, fyOf } from "@/lib/statutory-in";
import { canUseModule, planModules, requireWorkspace } from "@/lib/tenancy";
import { payrollTabs } from "../../tabs";
import { returnDeclaration, saveDeclaration, submitProof, verifyDeclaration } from "../actions";

export const metadata: Metadata = { title: "Investment declaration" };

const TONE: Record<string, Tone> = { declared: "butter", proof_submitted: "sky", verified: "mint" };

export default async function DeclarationPage(props: PageProps<"/app/payroll/declarations/[employeeId]">) {
  const ws = await requireWorkspace();
  if (ws.org.country !== "IN") notFound();
  const { employeeId } = await props.params;
  const { fy: rawFy } = await props.searchParams;
  const empId = Number(employeeId);
  if (!Number.isInteger(empId)) notFound();
  const today = todayYmd();
  const parsed = Number(Array.isArray(rawFy) ? rawFy[0] : rawFy);
  const fy = Number.isInteger(parsed) && parsed >= 2024 && parsed <= 2100 ? parsed : fyOf(today);

  const [emp] = await db
    .select()
    .from(schema.employees)
    .where(and(eq(schema.employees.id, empId), eq(schema.employees.orgId, ws.org.id)))
    .limit(1);
  if (!emp) notFound();
  const hr = canUseModule(ws, "payroll");
  const self = emp.userId != null && emp.userId === ws.user.id;
  if (!hr && (!self || !planModules(ws).includes("payroll"))) notFound();

  const [rec] = await db
    .select()
    .from(schema.taxDeclarations)
    .where(and(eq(schema.taxDeclarations.orgId, ws.org.id), eq(schema.taxDeclarations.employeeId, emp.id), eq(schema.taxDeclarations.fy, fy)))
    .limit(1);
  const window = await loadWindow(ws.org.id, fy);
  const state = windowState(window, today);
  const m = (n: number) => formatMoney(n, ws.org.currency);

  const declared = parseDeclared(rec?.declared);
  const verified = parseAmounts(rec?.verified);
  const regime = rec?.regime ?? "new";
  const status = rec?.status ?? null;
  // Employees edit only their own open, unsubmitted declaration; HR can always edit.
  const canEdit = hr || (state.declareOpen && (!status || status === "declared"));
  const canProof = !!rec && status !== "verified" && (hr || state.proofOpen);
  const cfg = taxYearConfig(fy);

  // Full-year comparison of both regimes using what's declared (or nothing).
  const cmp = compareRegimes({ fy, annualCtc: emp.annualCtc, pfEnrolled: emp.pfEnrolled, metro: emp.metro, dob: emp.dob, decl: declared });
  const rentCity = declared.rentMetro === true ? "metro" : declared.rentMetro === false ? "other" : "profile";

  return (
    <>
      <PageHeader
        title={`Investment declaration — ${emp.name}`}
        description={`Financial year ${fyLabel(fy)}. Choose the tax regime and declare investments; TDS is spread over the remaining months and revised whenever this changes. Estimates only — your final tax is settled when you file your return.`}
        tabs={hr ? payrollTabs(ws.org.country, "declarations") : undefined}
        actions={
          <>
            {status && <Badge tone={TONE[status]}>{STATUS_LABEL[status]}</Badge>}
            {hr && (
              <Link href={`/app/payroll/declarations?fy=${fy}`} className="text-sm text-ink-soft underline-offset-4 hover:underline">
                ← All employees
              </Link>
            )}
          </>
        }
      />
      <div className="mb-4 flex gap-4 text-sm">
        {[fyOf(today) - 1, fyOf(today), fyOf(today) + 1].map((y) => (
          <Link key={y} href={`/app/payroll/declarations/${emp.id}?fy=${y}`} className={y === fy ? "font-semibold underline underline-offset-4" : "text-ink-soft underline-offset-4 hover:underline"}>
            FY {fyLabel(y)}
          </Link>
        ))}
      </div>

      <p className="mb-4 text-sm text-ink-soft">
        Declarations {state.declareOpen ? "are open" : "closed"} ({formatDate(window.declareFrom)} – {formatDate(window.declareTo)}) · proofs {state.proofOpen ? "are open" : state.proofClosed ? "closed" : "open from " + formatDate(window.proofFrom)} until {formatDate(window.proofTo)}. After the proof deadline, TDS counts only HR-verified amounts.
        {rec?.hrNote && <span className="mt-1 block rounded-xl bg-butter/40 px-3 py-2 text-ink">HR note: {rec.hrNote}</span>}
      </p>

      <Card title="Which regime is cheaper?" className="mb-6">
        <Table compact>
          <thead>
            <tr>
              <Th>Estimated for the year</Th>
              <Th className="text-right">New regime</Th>
              <Th className="text-right">Old regime</Th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <Td>Gross salary</Td>
              <Td className="text-right tabular-nums">{m(cmp.new.grossSalary)}</Td>
              <Td className="text-right tabular-nums">{m(cmp.old.grossSalary)}</Td>
            </tr>
            <tr>
              <Td>Exemptions (HRA, LTA) &amp; standard deduction</Td>
              <Td className="text-right tabular-nums">{m(cmp.new.exemptions + cmp.new.standardDeduction)}</Td>
              <Td className="text-right tabular-nums">{m(cmp.old.exemptions + cmp.old.standardDeduction + cmp.old.professionalTax)}</Td>
            </tr>
            <tr>
              <Td>Home-loan interest &amp; Chapter VI-A deductions</Td>
              <Td className="text-right tabular-nums">{m(cmp.new.totalDeductions + cmp.new.housePropertyLoss)}</Td>
              <Td className="text-right tabular-nums">{m(cmp.old.totalDeductions + cmp.old.housePropertyLoss)}</Td>
            </tr>
            <tr>
              <Td>Taxable income</Td>
              <Td className="text-right tabular-nums">{m(cmp.new.taxableIncome)}</Td>
              <Td className="text-right tabular-nums">{m(cmp.old.taxableIncome)}</Td>
            </tr>
            <tr className="font-semibold">
              <Td>Tax incl. cess</Td>
              <Td className="text-right tabular-nums">{m(cmp.new.totalTax)}</Td>
              <Td className="text-right tabular-nums">{m(cmp.old.totalTax)}</Td>
            </tr>
          </tbody>
        </Table>
        <p className="mt-3 text-xs text-ink-soft">
          On the amounts entered below, the <b className="text-ink">{cmp.better} regime</b> costs less
          {cmp.new.totalTax !== cmp.old.totalTax && <> by {m(Math.abs(cmp.new.totalTax - cmp.old.totalTax))} a year</>}. The new regime is the default if you make no choice. PF, professional tax and HRA are taken from your salary structure.
        </p>
      </Card>

      <Card title="Declaration" className="mb-6">
        <ActionForm action={saveDeclaration} resetOnSuccess={false} className="grid gap-4">
          <input type="hidden" name="employeeId" value={emp.id} />
          <input type="hidden" name="fy" value={fy} />
          <fieldset disabled={!canEdit} className="grid gap-4 disabled:opacity-70">
            <Select label="Tax regime for this year" name="regime" defaultValue={regime} options={[{ value: "new", label: "New regime (default) — lower rates, almost no deductions" }, { value: "old", label: "Old regime — slabs with HRA, 80C, 80D and other deductions" }]} className="max-w-xl" />
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {AMOUNT_FIELDS.map((f) => (
                <div key={f.key}>
                  <Input label={`${f.label} (${f.section})`} name={f.key} type="number" step="0.01" min="0" defaultValue={fromMinor(declared[f.key]) || ""} />
                  <p className="mt-1 text-xs text-ink-mute">{f.hint}</p>
                </div>
              ))}
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="selfSenior" defaultChecked={declared.selfSenior} /> Self or spouse is a senior citizen (80D)
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="parentsSenior" defaultChecked={declared.parentsSenior} /> A parent is a senior citizen (80D)
              </label>
              <Select
                label="City where rent is paid"
                name="rentCity"
                defaultValue={rentCity}
                options={[
                  { value: "profile", label: `Use my profile (${emp.metro ? "metro" : "non-metro"})` },
                  { value: "metro", label: `50% city — ${cfg.hraMetroCities.join(", ")}` },
                  { value: "other", label: "Any other city (40%)" },
                ]}
              />
              <Input label="Landlord PAN (rent above ₹1,00,000)" name="landlordPan" defaultValue={declared.landlordPan ?? ""} maxLength={10} className="uppercase" placeholder="ABCDE1234F" />
            </div>
            <p className="text-xs text-ink-soft">
              Amounts are for the full financial year. Under the new regime only employer NPS (80CCD(2)) counts; standard deduction (₹75,000 new / ₹50,000 old) is applied automatically. Your own PF is included in 80C automatically. Section numbers follow the Income-tax Act 1961; the Income-tax Act 2025 renumbers them from 1 April 2026.
            </p>
          </fieldset>
          {canEdit ? (
            <div>
              <SubmitButton>Save declaration</SubmitButton>
            </div>
          ) : (
            <p className="text-sm text-ink-soft">{status && status !== "declared" ? "This declaration is locked while proofs are with HR. Ask HR to return it for changes." : "The declaration window is closed. Ask HR to update your declaration."}</p>
          )}
        </ActionForm>
      </Card>

      {rec && (
        <Card title="Proofs" className="mb-6">
          <p className="mb-3 text-sm text-ink-soft">
            Submit proofs (rent receipts, premium receipts, 80C certificates, loan interest certificates, LTA tickets) to HR through your usual channel and describe them here. HR then verifies the amounts.
            {rec.proofSubmittedAt && <> Last submitted {formatDate(rec.proofSubmittedAt)}.</>}
          </p>
          {rec.proofNote && <p className="mb-3 rounded-xl bg-paper px-3 py-2 text-sm whitespace-pre-line">{rec.proofNote}</p>}
          {canProof ? (
            <ActionForm action={submitProof} resetOnSuccess={false} className="grid gap-3">
              <input type="hidden" name="employeeId" value={emp.id} />
              <input type="hidden" name="fy" value={fy} />
              <Textarea label="Proofs submitted" name="proofNote" rows={3} defaultValue={rec.proofNote ?? ""} maxLength={1000} placeholder="e.g. Rent receipts Apr–Mar (12), LIC premium receipt, ELSS statement, home-loan interest certificate" required />
              <div>
                <SubmitButton variant="outline">{status === "proof_submitted" ? "Update proofs note" : "Submit proofs"}</SubmitButton>
              </div>
            </ActionForm>
          ) : (
            <p className="text-sm text-ink-soft">{status === "verified" ? "Verified by HR." : "The proof window is not open yet."}</p>
          )}
        </Card>
      )}

      {hr && rec && (
        <Card title="HR verification" className="mb-6">
          <p className="mb-3 text-sm text-ink-soft">
            Enter the amounts the proofs support. Verified amounts replace the declared ones for TDS; unverified claims stop counting after the proof deadline.
          </p>
          <ActionForm action={verifyDeclaration} resetOnSuccess={false} className="grid gap-3">
            <input type="hidden" name="employeeId" value={emp.id} />
            <input type="hidden" name="fy" value={fy} />
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {AMOUNT_FIELDS.map((f) => (
                <Input key={f.key} label={`${f.label} — verified`} name={f.key} type="number" step="0.01" min="0" defaultValue={fromMinor(rec.status === "verified" ? verified[f.key] : declared[f.key]) || ""} />
              ))}
            </div>
            <Input label="Note to employee (optional)" name="hrNote" defaultValue={rec.hrNote ?? ""} maxLength={500} />
            <div>
              <SubmitButton>Mark verified</SubmitButton>
            </div>
          </ActionForm>
          <ActionForm action={returnDeclaration} resetOnSuccess={false} className="mt-4 flex flex-wrap items-start gap-3 border-t border-line pt-4">
            <input type="hidden" name="employeeId" value={emp.id} />
            <input type="hidden" name="fy" value={fy} />
            <Input label="Return to employee — what needs fixing?" name="hrNote" maxLength={500} className="min-w-72 flex-1" />
            <div className="pt-[22px]">
              <SubmitButton variant="outline">Return to employee</SubmitButton>
            </div>
          </ActionForm>
        </Card>
      )}

      <Card title="LTA note" className="mb-6">
        <p className="text-sm text-ink-soft">
          Leave travel allowance is exempt only for actual domestic travel of the employee and family (two journeys in a block of four calendar years) and only up to the fare of the shortest route. Enter the exempt amount you can prove; HR confirms it against tickets.
        </p>
      </Card>
    </>
  );
}
