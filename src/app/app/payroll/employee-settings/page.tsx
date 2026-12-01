import type { Metadata } from "next";
import Link from "next/link";
import { and, eq, ne, sql } from "drizzle-orm";
import { ActionForm, Select, SubmitButton } from "@/components/app/forms";
import { Badge, Card, EmptyState, PageHeader, Table, Td, Th, type Tone } from "@/components/app/ui";
import { db, schema } from "@/db";
import { todayYmd } from "@/lib/format";
import { STATUS_LABEL } from "@/lib/payroll-declarations";
import { PENSION_SCHEMES, PENSION_SCHEME_LABELS, effectivePensionScheme, suggestPensionScheme, workEmirateOf } from "@/lib/payroll-pension-ae";
import { loadDeclarations } from "@/lib/payroll-tax-data";
import { fyLabel, fyOf } from "@/lib/statutory-in";
import { packFor, requireWorkspace } from "@/lib/tenancy";
import { payrollTabs } from "../tabs";
import { setPensionScheme, setRegime } from "./actions";

export const metadata: Metadata = { title: "Employee payroll settings" };

const TONE: Record<string, Tone> = { declared: "butter", proof_submitted: "sky", verified: "mint" };

export default async function EmployeeSettingsPage() {
  const ws = await requireWorkspace({ module: "payroll" });
  const pack = packFor(ws);
  const uae = pack.code === "AE";
  const fy = fyOf(todayYmd());

  const emps = await db
    .select()
    .from(schema.employees)
    .where(and(eq(schema.employees.orgId, ws.org.id), ne(schema.employees.status, "exited"), sql`${schema.employees.annualCtc} > 0`))
    .orderBy(schema.employees.code);
  const decls = await loadDeclarations(ws.org.id, fy);

  return (
    <>
      <PageHeader
        title="Employee payroll settings"
        description={
          uae
            ? "Pension scheme per employee. It is suggested from nationality and work emirate (Abu Dhabi → ADPF, other emirates → GPSSA, GCC nationals → home-country scheme) and can be overridden here."
            : `Tax regime per employee for FY ${fyLabel(fy)}. New regime is the default; employees can choose for themselves on their declaration page.`
        }
        tabs={payrollTabs(ws.org.country, "settings")}
      />
      <Card>
        {emps.length === 0 ? (
          <EmptyState title="No employees on payroll yet" />
        ) : uae ? (
          <Table>
            <thead>
              <tr>
                <Th>Employee</Th>
                <Th>Nationality</Th>
                <Th>Work emirate</Th>
                <Th>Suggested</Th>
                <Th>Pension scheme</Th>
              </tr>
            </thead>
            <tbody>
              {emps.map((e) => {
                const emirate = workEmirateOf(e.workLocation, ws.org.state, pack.regions);
                const suggested = suggestPensionScheme({ nationality: e.nationality, workEmirate: emirate });
                const effective = effectivePensionScheme(e.pensionScheme, { nationality: e.nationality, workEmirate: emirate });
                return (
                  <tr key={e.id}>
                    <Td>
                      <p className="font-medium">{e.name}</p>
                      <p className="font-mono text-xs text-ink-mute">{e.code}</p>
                    </Td>
                    <Td>{e.nationality ?? "—"}</Td>
                    <Td>{emirate ?? "—"}</Td>
                    <Td>{PENSION_SCHEME_LABELS[suggested]}</Td>
                    <Td>
                      <ActionForm action={setPensionScheme} resetOnSuccess={false} className="flex items-start gap-2">
                        <input type="hidden" name="employeeId" value={e.id} />
                        <Select
                          label=""
                          name="scheme"
                          defaultValue={e.pensionScheme ?? ""}
                          className="min-w-64"
                          options={[{ value: "", label: `Automatic — ${PENSION_SCHEME_LABELS[suggested]}` }, ...PENSION_SCHEMES.map((s) => ({ value: s, label: PENSION_SCHEME_LABELS[s] }))]}
                          aria-label={`Pension scheme for ${e.name}`}
                        />
                        <SubmitButton variant="outline">Save</SubmitButton>
                      </ActionForm>
                      {!e.pensionScheme && effective !== "none" && <p className="mt-1 text-xs text-ink-mute">In use: {PENSION_SCHEME_LABELS[effective]}</p>}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Employee</Th>
                <Th>PAN</Th>
                <Th>Declaration</Th>
                <Th>Tax regime</Th>
              </tr>
            </thead>
            <tbody>
              {emps.map((e) => {
                const d = decls.get(e.id);
                return (
                  <tr key={e.id}>
                    <Td>
                      <p className="font-medium">{e.name}</p>
                      <p className="font-mono text-xs text-ink-mute">{e.code}</p>
                    </Td>
                    <Td className="font-mono text-xs">{e.pan ?? <span className="text-signal">Missing</span>}</Td>
                    <Td>
                      {d ? <Badge tone={TONE[d.status]}>{STATUS_LABEL[d.status]}</Badge> : <span className="text-sm text-ink-mute">None</span>}{" "}
                      <Link href={`/app/payroll/declarations/${e.id}?fy=${fy}`} className="text-sm underline-offset-4 hover:underline">
                        Open
                      </Link>
                    </Td>
                    <Td>
                      <ActionForm action={setRegime} resetOnSuccess={false} className="flex items-start gap-2">
                        <input type="hidden" name="employeeId" value={e.id} />
                        <input type="hidden" name="fy" value={fy} />
                        <Select label="" name="regime" defaultValue={d?.regime ?? "new"} options={[{ value: "new", label: "New regime" }, { value: "old", label: "Old regime" }]} aria-label={`Tax regime for ${e.name}`} />
                        <SubmitButton variant="outline">Save</SubmitButton>
                      </ActionForm>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
