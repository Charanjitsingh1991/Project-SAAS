import type { Metadata } from "next";
import Link from "next/link";
import { asc, eq } from "drizzle-orm";
import { ActionForm, Input, Select, SubmitButton } from "@/components/app/forms";
import { Card, EmptyState, PageHeader, StatusBadge, Table, Td, Th } from "@/components/app/ui";
import { db, schema } from "@/db";
import { YMD } from "@/lib/finance-utils";
import { formatDate, formatMoney, todayYmd } from "@/lib/format";
import { CURRENCY_OPTIONS, formatRate, parseRate } from "@/lib/fx";
import { lastRates, listRevaluations, previewRevaluation, rateHistory } from "@/lib/fx-data";
import { requireWorkspace } from "@/lib/tenancy";
import { ConfirmAction } from "../_components/confirm-action";
import { FINANCE_TABS } from "../tabs";
import { addRateAction, postRevaluationAction, setDefaultCurrencyAction, undoRevaluationAction } from "./actions";

export const metadata: Metadata = { title: "Currencies" };

export default async function CurrenciesPage({ searchParams }: PageProps<"/app/finance/currencies">) {
  const ws = await requireWorkspace({ module: "finance" });
  const sp = await searchParams;
  const orgId = ws.org.id;
  const base = ws.org.currency;
  const today = todayYmd();
  const asOf = typeof sp.date === "string" && YMD.test(sp.date) && sp.date <= today ? sp.date : today;
  const foreignOptions = CURRENCY_OPTIONS.filter((c) => c.value !== base);

  const [rates, history, companies, vendors, revals] = await Promise.all([
    lastRates(orgId),
    rateHistory(orgId, 15),
    db.select({ id: schema.companies.id, name: schema.companies.name, cur: schema.companies.defaultCurrency }).from(schema.companies).where(eq(schema.companies.orgId, orgId)).orderBy(asc(schema.companies.name)),
    db.select({ id: schema.vendors.id, name: schema.vendors.name, cur: schema.vendors.defaultCurrency }).from(schema.vendors).where(eq(schema.vendors.orgId, orgId)).orderBy(asc(schema.vendors.name)),
    listRevaluations(orgId),
  ]);

  // Revaluation preview: entered rates (rate_XXX) or the last rate used per currency.
  const entered: Record<string, number> = {};
  for (const [k, v] of Object.entries(sp)) {
    const m = /^rate_([A-Z]{3})$/.exec(k);
    const r = m && typeof v === "string" ? parseRate(v) : null;
    if (m && r) entered[m[1]] = r;
  }
  const openItems = await previewRevaluation(orgId, base, asOf, {});
  const effective: Record<string, number> = {};
  for (const c of openItems.currencies) effective[c] = entered[c] ?? rates[c]?.rate ?? 0;
  const preview = await previewRevaluation(orgId, base, asOf, effective);

  return (
    <>
      <PageHeader
        title="Currencies"
        description={`Your books are kept in ${base}. Invoices, credit notes, bills and payments can be in another currency at a rate you enter; the ledger always posts in ${base}.`}
        tabs={FINANCE_TABS("currencies")}
      />

      <div className="grid gap-6 xl:grid-cols-2">
        <Card title="Exchange rates">
          {Object.keys(rates).length === 0 ? (
            <EmptyState title="No foreign-currency rates yet">Rates are remembered from the documents you create. You can also add one below.</EmptyState>
          ) : (
            <Table compact>
              <thead>
                <tr>
                  <Th>Currency</Th>
                  <Th className="text-right">Last rate</Th>
                  <Th>Date</Th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(rates).map(([code, r]) => (
                  <tr key={code}>
                    <Td className="font-medium">{code}</Td>
                    <Td className="text-right tabular-nums">
                      1 {code} = {formatRate(r.rate)} {base}
                    </Td>
                    <Td className="whitespace-nowrap">{formatDate(r.date)}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          <ActionForm action={addRateAction} className="mt-6 grid gap-3 sm:grid-cols-4">
            <Select label="Currency" name="currency" options={foreignOptions} />
            <Input label={`Rate (${base})`} name="rate" inputMode="decimal" placeholder="0.00" required />
            <Input label="Date" name="date" type="date" defaultValue={today} required />
            <div className="self-end">
              <SubmitButton className="w-full" variant="outline">
                Save rate
              </SubmitButton>
            </div>
          </ActionForm>
          {history.length > 0 && (
            <details className="mt-4 text-sm">
              <summary className="cursor-pointer text-ink-soft">Recent rate history</summary>
              <ul className="mt-2 space-y-1 text-xs text-ink-soft">
                {history.map((h) => (
                  <li key={h.id}>
                    {formatDate(h.date)} · {h.currency} {formatRate(h.rate)} <span className="text-ink-mute">({h.source.replace("_", " ")})</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </Card>

        <Card title="Default currency">
          <p className="mb-3 text-sm text-ink-soft">Pre-selected when you pick a customer on an invoice or a vendor on a bill. Leave on {base} for local parties.</p>
          {companies.length + vendors.length === 0 ? (
            <EmptyState title="No customers or vendors yet" />
          ) : (
            <div className="max-h-96 space-y-1 overflow-y-auto pr-1">
              {[...companies.map((c) => ({ ...c, kind: "company" as const })), ...vendors.map((v) => ({ ...v, kind: "vendor" as const }))].map((p) => (
                <ActionForm key={`${p.kind}-${p.id}`} action={setDefaultCurrencyAction} resetOnSuccess={false} className="flex items-center gap-2 text-sm">
                  <input type="hidden" name="kind" value={p.kind} />
                  <input type="hidden" name="id" value={p.id} />
                  <span className="min-w-0 flex-1 truncate">
                    {p.name} <span className="text-xs text-ink-mute">{p.kind === "company" ? "customer" : "vendor"}</span>
                  </span>
                  <select name="currency" defaultValue={p.cur ?? base} aria-label={`Default currency for ${p.name}`} className="h-8 rounded-lg border border-line bg-paper/60 px-1 text-xs">
                    {CURRENCY_OPTIONS.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.value}
                      </option>
                    ))}
                  </select>
                  <SubmitButton className="h-8 px-3 text-xs" variant="outline">
                    Save
                  </SubmitButton>
                </ActionForm>
              ))}
            </div>
          )}
        </Card>
      </div>

      <Card title="Period-end revaluation" className="mt-6">
        <p className="mb-4 max-w-3xl text-sm text-ink-soft">
          Revalue open foreign-currency receivables and payables at closing rates. The unrealized gain or loss is posted to its own FX accounts on the chosen date and reverses automatically the next day, so later payments still settle against the original booking and realized FX stays correct.
        </p>
        <form method="get" className="mb-4 flex flex-wrap items-end gap-3 text-sm">
          <label className="grid gap-1">
            <span className="text-ink-soft">Revalue as at</span>
            <input type="date" name="date" defaultValue={asOf} max={today} className="h-9 rounded-full border border-ink/20 bg-card px-3" />
          </label>
          {openItems.currencies.map((c) => (
            <label key={c} className="grid gap-1">
              <span className="text-ink-soft">
                1 {c} = ? {base}
              </span>
              <input name={`rate_${c}`} defaultValue={effective[c] ? formatRate(effective[c]) : ""} inputMode="decimal" className="h-9 w-28 rounded-full border border-ink/20 bg-card px-3" />
            </label>
          ))}
          <button type="submit" className="h-9 rounded-full border border-ink/20 px-5 font-medium hover:border-ink">
            Preview
          </button>
        </form>

        {preview.items.length === 0 ? (
          <EmptyState title="No open foreign-currency balances">Nothing to revalue as at {formatDate(asOf)}.</EmptyState>
        ) : (
          <>
            <Table>
              <thead>
                <tr>
                  <Th>Type</Th>
                  <Th>Document</Th>
                  <Th className="text-right">Open amount</Th>
                  <Th className="text-right">Carrying ({base})</Th>
                  <Th className="text-right">At closing rate</Th>
                  <Th className="text-right">Adjustment</Th>
                </tr>
              </thead>
              <tbody>
                {preview.items.map((it) => {
                  const row = preview.rows.find((r) => r.kind === it.kind && r.id === it.id);
                  return (
                    <tr key={`${it.kind}-${it.id}`}>
                      <Td>{it.kind === "ar" ? "Receivable" : "Payable"}</Td>
                      <Td>
                        {it.kind === "ar" ? (
                          <Link href={`/app/finance/invoices/${it.id}`} className="font-medium hover:underline">
                            {it.number}
                          </Link>
                        ) : (
                          it.number
                        )}
                      </Td>
                      <Td className="text-right tabular-nums">{formatMoney(it.docBalance, it.currency)}</Td>
                      <Td className="text-right tabular-nums">{formatMoney(it.carryingBase, base)}</Td>
                      <Td className="text-right tabular-nums">{row ? formatMoney(row.revaluedBase, base) : "—"}</Td>
                      <Td className="text-right font-medium tabular-nums">{row ? formatMoney(row.adjustment, base) : "—"}</Td>
                    </tr>
                  );
                })}
                <tr className="bg-paper/40 font-semibold">
                  <td colSpan={5} className="border-b border-line/70 px-5 py-3">
                    Net unrealized {preview.netGainLoss >= 0 ? "gain" : "loss"} (receivables − payables)
                  </td>
                  <Td className="text-right tabular-nums">{formatMoney(preview.netGainLoss, base)}</Td>
                </tr>
              </tbody>
            </Table>
            <ActionForm action={postRevaluationAction} resetOnSuccess={false} className="mt-6 flex flex-wrap items-center gap-3">
              <input type="hidden" name="date" value={asOf} />
              {Object.entries(effective).map(([c, r]) => (r ? <input key={c} type="hidden" name={`rate_${c}`} value={r} /> : null))}
              <SubmitButton>Post revaluation as at {formatDate(asOf)}</SubmitButton>
            </ActionForm>
          </>
        )}

        {revals.length > 0 && (
          <div className="mt-8">
            <h3 className="mb-2 font-display text-sm font-semibold">Posted revaluations</h3>
            <ul className="divide-y divide-line text-sm">
              {revals.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                  <span>
                    {formatDate(r.date)} · {r.netGainLoss >= 0 ? "gain" : "loss"} {formatMoney(Math.abs(r.netGainLoss), base)}
                    <span className="ml-2 text-xs text-ink-mute">
                      {Object.entries(JSON.parse(r.rates) as Record<string, number>)
                        .map(([c, v]) => `${c} ${formatRate(v)}`)
                        .join(" · ")}
                    </span>
                  </span>
                  <span className="flex items-center gap-2">
                    <StatusBadge value={r.status} />
                    {r.status === "posted" && (
                      <ConfirmAction action={undoRevaluationAction} fields={{ id: r.id }} confirm="Undo this revaluation? Both ledger entries are cancelled." variant="danger" className="h-7 px-3 text-xs">
                        Undo
                      </ConfirmAction>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>
    </>
  );
}
