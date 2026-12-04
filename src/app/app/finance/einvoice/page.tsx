import type { Metadata } from "next";
import Link from "next/link";
import { and, asc, eq, inArray } from "drizzle-orm";
import { ActionForm, Input, Select, SubmitButton } from "@/components/app/forms";
import { Card, EmptyState, PageHeader, StatusBadge, Table, Td, Th } from "@/components/app/ui";
import { db, schema } from "@/db";
import { fiscalYearFor } from "@/lib/countries";
import { einvoiceSettings, irpForRange, pintForInvoice } from "@/lib/einvoice-data";
import { LEGAL_ID_TYPES } from "@/lib/einvoice-ae";
import { IRP_SUPPLY_LABEL, IRP_SUPPLY_TYPES } from "@/lib/einvoice-in";
import { YMD } from "@/lib/finance-utils";
import { formatDate, formatMoney, todayYmd } from "@/lib/format";
import { requireWorkspace } from "@/lib/tenancy";
import { FINANCE_TABS } from "../tabs";
import { saveEinvoiceSettingsAction } from "./actions";

export const metadata: Metadata = { title: "E-invoicing" };

type Issue = { field: string; message: string };

export default async function EinvoicePage({ searchParams }: PageProps<"/app/finance/einvoice">) {
  const ws = await requireWorkspace({ module: "finance" });
  const sp = await searchParams;
  const org = ws.org;
  const isIN = org.country === "IN";
  const today = todayYmd();
  const [fyFrom] = fiscalYearFor(today, org.fiscalYearStart);
  let from = typeof sp.from === "string" && YMD.test(sp.from) ? sp.from : fyFrom;
  let to = typeof sp.to === "string" && YMD.test(sp.to) ? sp.to : today;
  if (to < from) [from, to] = [to, from];
  const supplyType = (IRP_SUPPLY_TYPES as readonly string[]).includes(String(sp.type)) ? String(sp.type) : "B2B";
  const settings = await einvoiceSettings(org.id);

  type Row = { id: number; number: string; customer: string; issueDate: string; total: number; currency: string | null; errors: Issue[]; warnings: Issue[]; stored: boolean; exportedAt: Date | null };
  let rows: Row[] = [];
  if (isIN) {
    const r = await irpForRange(org, from, to, supplyType as (typeof IRP_SUPPLY_TYPES)[number]);
    rows = r.rows.map(({ invoice: i, result }) => ({
      id: i.id,
      number: i.number,
      customer: i.customerName,
      issueDate: i.issueDate,
      total: i.total,
      currency: i.currency,
      errors: result.errors,
      warnings: result.warnings,
      stored: !!i.irn,
      exportedAt: i.einvoiceExportedAt,
    }));
  } else {
    const invs = await db
      .select({ id: schema.invoices.id })
      .from(schema.invoices)
      .where(and(eq(schema.invoices.orgId, org.id), inArray(schema.invoices.status, ["sent", "partial", "paid"])))
      .orderBy(asc(schema.invoices.issueDate));
    const ids = invs.map((i) => i.id);
    const all = await Promise.all(ids.map((id) => pintForInvoice(org, id)));
    rows = all
      .filter((x): x is NonNullable<typeof x> => !!x && x.invoice.issueDate >= from && x.invoice.issueDate <= to)
      .slice(0, 150)
      .map(({ invoice: i, result }) => ({
        id: i.id,
        number: i.number,
        customer: i.customerName,
        issueDate: i.issueDate,
        total: i.total,
        currency: i.currency,
        errors: result.errors.filter((e) => e.field !== "Invoice.UUID"),
        warnings: result.warnings,
        stored: !!i.einvoiceRef,
        exportedAt: i.einvoiceExportedAt,
      }));
  }
  const ready = rows.filter((r) => r.errors.length === 0);

  return (
    <>
      <PageHeader
        title="E-invoicing"
        description={
          isIN
            ? "Generate NIC IRP e-invoice JSON (schema 1.1), upload it to the IRP, then store the IRN and signed QR here."
            : "Generate PINT AE (Peppol UBL 2.1) invoice XML for your Accredited Service Provider."
        }
        tabs={FINANCE_TABS("einvoice")}
      />

      <div className="mb-6 rounded-2xl border border-line bg-butter/40 p-4 text-sm">
        <p className="font-medium">Export only — nothing is submitted from here.</p>
        <p className="mt-1 text-ink-soft">
          {isIN
            ? "Reporting to the IRP directly needs GST e-invoice API credentials from a GSP, which aren't configured in this app. Download the JSON, upload it on the IRP portal (or through your GSP), then paste the IRN, Ack No., Ack date and signed QR back on the invoice."
            : "Transmission over the Peppol network needs an Accredited Service Provider (ASP) account, which isn't configured in this app. Download the XML, submit it through your ASP, then record the ASP reference on the invoice."}
        </p>
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-6">
          <Card title="Invoices in range">
            <form method="get" className="mb-4 flex flex-wrap items-end gap-3 text-sm">
              <label className="grid gap-1">
                <span className="text-ink-soft">From</span>
                <input type="date" name="from" defaultValue={from} className="h-9 rounded-full border border-ink/20 bg-card px-3" />
              </label>
              <label className="grid gap-1">
                <span className="text-ink-soft">To</span>
                <input type="date" name="to" defaultValue={to} className="h-9 rounded-full border border-ink/20 bg-card px-3" />
              </label>
              {isIN && (
                <label className="grid gap-1">
                  <span className="text-ink-soft">Supply type</span>
                  <select name="type" defaultValue={supplyType} className="h-9 rounded-full border border-ink/20 bg-card px-3">
                    {IRP_SUPPLY_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {IRP_SUPPLY_LABEL[t]}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <button type="submit" className="h-9 rounded-full border border-ink/20 px-5 font-medium hover:border-ink">
                Apply
              </button>
              {isIN && (
                <button
                  type="submit"
                  formAction="/app/finance/einvoice/export"
                  disabled={ready.length === 0}
                  className="h-9 rounded-full bg-ink px-5 font-medium text-paper hover:bg-ink/85 disabled:opacity-40"
                >
                  Download JSON ({ready.length} ready)
                </button>
              )}
            </form>
            {rows.length === 0 ? (
              <EmptyState title="No sent invoices in this range" />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <Th>Invoice</Th>
                    <Th>Customer</Th>
                    <Th className="text-right">Total</Th>
                    <Th>{isIN ? "IRN" : "ASP ref."}</Th>
                    <Th>Export</Th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className="align-top">
                      <Td>
                        <Link href={`/app/finance/invoices/${r.id}`} className="font-medium hover:underline">
                          {r.number}
                        </Link>
                        <span className="block text-xs text-ink-mute">{formatDate(r.issueDate)}</span>
                      </Td>
                      <Td>{r.customer}</Td>
                      <Td className="text-right tabular-nums">{formatMoney(r.total, r.currency ?? org.currency)}</Td>
                      <Td>{r.stored ? <StatusBadge value="paid" /> : <span className="text-xs text-ink-mute">not stored</span>}</Td>
                      <Td>
                        {r.errors.length === 0 ? (
                          <span className="text-xs text-ink-soft">
                            Ready
                            {r.exportedAt ? ` · exported ${formatDate(r.exportedAt.toISOString().slice(0, 10))}` : ""}
                            {r.warnings.length > 0 && ` · ${r.warnings.length} note${r.warnings.length === 1 ? "" : "s"}`}
                          </span>
                        ) : (
                          <details>
                            <summary className="cursor-pointer text-xs font-medium text-signal">
                              {r.errors.length} issue{r.errors.length === 1 ? "" : "s"} to fix
                            </summary>
                            <ul className="mt-1 max-w-sm list-disc space-y-0.5 pl-4 text-xs text-ink-soft">
                              {r.errors.map((e, i) => (
                                <li key={i}>{e.message}</li>
                              ))}
                            </ul>
                          </details>
                        )}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>
        </div>

        <Card title="Seller details" className="h-fit">
          <ActionForm action={saveEinvoiceSettingsAction} resetOnSuccess={false} className="space-y-3">
            <p className="text-xs text-ink-mute">
              Used as the seller block of every export. {isIN ? "GSTIN and state come from workspace settings" : "TRN and emirate come from workspace settings"}
              {org.gstin ? ` (${org.gstin}${org.state ? `, ${org.state}` : ""}).` : " — add them there first."}
            </p>
            <Input label="Legal name" name="legalName" defaultValue={settings?.legalName ?? org.name} />
            <Input label="Trade name (optional)" name="tradeName" defaultValue={settings?.tradeName ?? ""} />
            <Input label="Address line 1" name="addressLine1" defaultValue={settings?.addressLine1 ?? ""} />
            <Input label="Address line 2" name="addressLine2" defaultValue={settings?.addressLine2 ?? ""} />
            <div className="grid grid-cols-2 gap-3">
              <Input label="City / location" name="city" defaultValue={settings?.city ?? ""} />
              <Input label={isIN ? "PIN code" : "Postcode (optional)"} name="pincode" inputMode="numeric" defaultValue={settings?.pincode ?? ""} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Input label="Phone" name="phone" defaultValue={settings?.phone ?? org.phone ?? ""} />
              <Input label="Email" name="email" type="email" defaultValue={settings?.email ?? ""} />
            </div>
            {!isIN && (
              <>
                <Select
                  label="Legal registration type"
                  name="legalIdType"
                  placeholder="— Select —"
                  options={LEGAL_ID_TYPES.map((t) => ({ value: t.value, label: t.label }))}
                  defaultValue={settings?.legalIdType ?? ""}
                />
                <Input label="Legal registration number" name="legalId" defaultValue={settings?.legalId ?? ""} />
                <Input label="Issuing authority (for trade licences)" name="legalAuthority" defaultValue={settings?.legalAuthority ?? ""} />
                <Input label="IBAN (for credit-transfer payment means)" name="iban" defaultValue={settings?.iban ?? ""} className="[&_input]:uppercase" />
              </>
            )}
            <SubmitButton className="w-full">Save seller details</SubmitButton>
          </ActionForm>
        </Card>
      </div>
    </>
  );
}
