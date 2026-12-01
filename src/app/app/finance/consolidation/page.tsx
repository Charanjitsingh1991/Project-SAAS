import type { Metadata } from "next";
import { ActionForm, Input, SubmitButton } from "@/components/app/forms";
import { Card, EmptyState, PageHeader } from "@/components/app/ui";
import { currenciesNeedingRates, type CLine, type Consolidation } from "@/lib/consolidation";
import { buildConsolidation, eligibleOrgs, parseConsolidationQuery } from "@/lib/consolidation-data";
import { fiscalYearFor } from "@/lib/countries";
import { formatDate, formatMoney, todayYmd } from "@/lib/format";
import { CURRENCY_OPTIONS } from "@/lib/fx";
import { requireWorkspace } from "@/lib/tenancy";
import { cn } from "@/lib/utils";
import { ConfirmAction } from "../_components/confirm-action";
import { FINANCE_TABS } from "../tabs";
import { addEliminationAction, deleteEliminationAction } from "./actions";

export const metadata: Metadata = { title: "Group consolidation" };

const REPORTS = [
  { key: "pl", label: "Profit & loss" },
  { key: "bs", label: "Balance sheet" },
  { key: "tb", label: "Trial balance" },
] as const;
type ReportKey = (typeof REPORTS)[number]["key"];

const cell = "border-b border-line/70 px-4 py-2.5 text-right tabular-nums whitespace-nowrap";
const head = "border-b border-line px-4 py-3 font-mono text-[11px] font-normal tracking-widest text-ink-mute uppercase";

export default async function ConsolidationPage({ searchParams }: PageProps<"/app/finance/consolidation">) {
  const ws = await requireWorkspace({ module: "finance", manage: true });
  const sp = await searchParams;
  const eligible = await eligibleOrgs(ws.user.id);
  const today = todayYmd();
  const [fyFrom, fyTo] = fiscalYearFor(today, ws.org.fiscalYearStart);
  const q = parseConsolidationQuery(sp, { presentation: ws.org.currency, from: fyFrom, to: fyTo < today ? fyTo : today, orgIds: eligible.map((o) => o.id) });
  const report: ReportKey = REPORTS.some((r) => r.key === sp.r) ? (sp.r as ReportKey) : "pl";

  if (eligible.length < 2) {
    return (
      <>
        <PageHeader title="Group consolidation" description="Combine several workspaces into one set of statements." tabs={FINANCE_TABS("consolidation")} />
        <EmptyState title="Consolidation needs two or more workspaces">
          You are an owner or admin of {eligible.length} workspace{eligible.length === 1 ? "" : "s"}. Only workspaces where you hold the owner or admin role can be consolidated, and other workspaces are never included.
        </EmptyState>
      </>
    );
  }

  const view = await buildConsolidation(ws.user.id, q);
  const pres = q.presentation;
  const money = (v: number) => formatMoney(v, pres);
  const needRates = currenciesNeedingRates(view.selected, pres);
  const baseQuery = new URLSearchParams();
  for (const o of view.selected) baseQuery.append("org", String(o.id));
  baseQuery.set("cur", pres);
  baseQuery.set("from", q.from);
  baseQuery.set("to", q.to);
  for (const [cur, r] of Object.entries(q.rates)) {
    if (r.average) baseQuery.set(`avg_${cur}`, String(r.average));
    if (r.closing) baseQuery.set(`close_${cur}`, String(r.closing));
    if (r.historical) baseQuery.set(`hist_${cur}`, String(r.historical));
  }
  const withReport = (r: string) => `${new URLSearchParams([...baseQuery.entries(), ["r", r]])}`;

  const res = view.result;
  const n = view.selected.length;

  const renderLines = (lines: CLine[]) =>
    lines.map((l) => (
      <tr key={l.key}>
        <td className="border-b border-line/70 px-4 py-2.5">
          {l.code && <span className="text-ink-mute">{l.code} </span>}
          {l.name}
        </td>
        {l.byEntity.map((v, i) => (
          <td key={i} className={cell}>
            {v ? money(v) : "—"}
          </td>
        ))}
        <td className={cell}>{l.elim ? money(l.elim) : "—"}</td>
        <td className={cn(cell, "font-medium")}>{money(l.total)}</td>
      </tr>
    ));
  const title = (t: string) => (
    <tr>
      <td colSpan={n + 3} className="bg-paper/70 px-4 py-2 font-mono text-[11px] tracking-widest text-ink-mute uppercase">
        {t}
      </td>
    </tr>
  );
  const totalRow = (label: string, c: { byEntity: number[]; elim: number; total: number }, strong = false) => (
    <tr className={cn("bg-paper/40 font-semibold", strong && "bg-lime/30")}>
      <td className="border-b border-line/70 px-4 py-2.5">{label}</td>
      {c.byEntity.map((v, i) => (
        <td key={i} className={cell}>
          {money(v)}
        </td>
      ))}
      <td className={cell}>{money(c.elim)}</td>
      <td className={cell}>{money(c.total)}</td>
    </tr>
  );
  const sum = (lines: CLine[]) => ({
    byEntity: Array.from({ length: n }, (_, i) => lines.reduce((s, l) => s + l.byEntity[i], 0)),
    elim: lines.reduce((s, l) => s + l.elim, 0),
    total: lines.reduce((s, l) => s + l.total, 0),
  });

  const statement = (c: Consolidation) => (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] text-left text-sm">
        <thead>
          <tr>
            <th className={head}>Line</th>
            {c.entities.map((e) => (
              <th key={e.id} className={cn(head, "text-right")}>
                {e.name}
                <span className="block text-[10px] normal-case tracking-normal text-ink-mute">{e.currency} → {pres}</span>
              </th>
            ))}
            <th className={cn(head, "text-right")}>Eliminations</th>
            <th className={cn(head, "text-right")}>Consolidated</th>
          </tr>
        </thead>
        <tbody>
          {report === "pl" && (
            <>
              {title("Income")}
              {renderLines(c.pl.income)}
              {totalRow("Total income", sum(c.pl.income))}
              {title("Expenses")}
              {renderLines(c.pl.expenses)}
              {totalRow("Total expenses", sum(c.pl.expenses))}
              {totalRow("Net profit", c.pl.net, true)}
            </>
          )}
          {report === "bs" && (
            <>
              {title("Assets")}
              {renderLines(c.bs.assets)}
              {totalRow("Total assets", c.bs.totals.assets)}
              {title("Liabilities")}
              {renderLines(c.bs.liabilities)}
              {totalRow("Total liabilities", c.bs.totals.liabilities)}
              {title("Equity")}
              {renderLines(c.bs.equity)}
              {totalRow("Total equity", c.bs.totals.equity)}
              {totalRow("Liabilities + equity", { byEntity: c.bs.totals.liabilities.byEntity.map((v, i) => v + c.bs.totals.equity.byEntity[i]), elim: c.bs.totals.liabilities.elim + c.bs.totals.equity.elim, total: c.bs.totals.liabilities.total + c.bs.totals.equity.total }, true)}
            </>
          )}
          {report === "tb" && (
            <>
              {title("Debit-positive · credits negative")}
              {c.tb.rows.map((r) => (
                <tr key={r.key}>
                  <td className="border-b border-line/70 px-4 py-2.5">
                    {r.code && <span className="text-ink-mute">{r.code} </span>}
                    {r.name}
                  </td>
                  {r.byEntity.map((v, i) => (
                    <td key={i} className={cell}>
                      {v ? money(v) : "—"}
                    </td>
                  ))}
                  <td className={cell}>{r.elim ? money(r.elim) : "—"}</td>
                  <td className={cn(cell, "font-medium")}>{money(r.total)}</td>
                </tr>
              ))}
              {totalRow("Net (must be zero)", { byEntity: c.tb.rows.length ? c.entities.map((_, i) => c.tb.rows.reduce((s, r) => s + r.byEntity[i], 0)) : [], elim: c.tb.rows.reduce((s, r) => s + r.elim, 0), total: c.tb.rows.reduce((s, r) => s + r.total, 0) }, true)}
            </>
          )}
        </tbody>
      </table>
    </div>
  );

  return (
    <>
      <PageHeader
        title="Group consolidation"
        description="Consolidated statements across the workspaces you own or administer, translated into one presentation currency."
        tabs={FINANCE_TABS("consolidation")}
      />

      <Card title="Scope" className="mb-6">
        <form method="get" className="space-y-4 text-sm">
          <input type="hidden" name="r" value={report} />
          <fieldset>
            <legend className="mb-2 text-xs font-medium text-ink-soft">Workspaces (only those where you are owner or admin)</legend>
            <div className="flex flex-wrap gap-2">
              {eligible.map((o) => (
                <label key={o.id} className="flex items-center gap-2 rounded-full border border-line px-3 py-1.5">
                  <input type="checkbox" name="org" value={o.id} defaultChecked={q.orgIds.includes(o.id)} className="size-4 accent-ink" />
                  {o.name} <span className="text-xs text-ink-mute">{o.currency}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="flex flex-wrap items-end gap-3">
            <label className="grid gap-1">
              <span className="text-ink-soft">Presentation currency</span>
              <select name="cur" defaultValue={pres} className="h-9 rounded-full border border-ink/20 bg-card px-3">
                {CURRENCY_OPTIONS.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1">
              <span className="text-ink-soft">From</span>
              <input type="date" name="from" defaultValue={q.from} className="h-9 rounded-full border border-ink/20 bg-card px-3" />
            </label>
            <label className="grid gap-1">
              <span className="text-ink-soft">To</span>
              <input type="date" name="to" defaultValue={q.to} className="h-9 rounded-full border border-ink/20 bg-card px-3" />
            </label>
          </div>
          {needRates.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-ink-soft">
                Rates into {pres}: profit &amp; loss at the average rate, balance sheet at the closing rate. Equity and opening retained earnings use the historical rate (closing if blank); the difference is the currency translation reserve.
              </p>
              <div className="flex flex-wrap gap-4">
                {needRates.map((c) => (
                  <div key={c} className="flex items-end gap-2">
                    <span className="pb-2 font-medium">1 {c} =</span>
                    <label className="grid gap-1">
                      <span className="text-xs text-ink-soft">Average ({pres})</span>
                      <input name={`avg_${c}`} defaultValue={q.rates[c]?.average ?? ""} inputMode="decimal" className="h-9 w-28 rounded-full border border-ink/20 bg-card px-3" />
                    </label>
                    <label className="grid gap-1">
                      <span className="text-xs text-ink-soft">Closing ({pres})</span>
                      <input name={`close_${c}`} defaultValue={q.rates[c]?.closing ?? ""} inputMode="decimal" className="h-9 w-28 rounded-full border border-ink/20 bg-card px-3" />
                    </label>
                    <label className="grid gap-1">
                      <span className="text-xs text-ink-soft">Historical (optional)</span>
                      <input name={`hist_${c}`} defaultValue={q.rates[c]?.historical ?? ""} inputMode="decimal" className="h-9 w-28 rounded-full border border-ink/20 bg-card px-3" />
                    </label>
                  </div>
                ))}
              </div>
            </div>
          )}
          <button type="submit" className="h-9 rounded-full bg-ink px-5 font-medium text-paper hover:bg-ink/85">
            Apply
          </button>
        </form>
      </Card>

      {view.selected.length === 0 ? (
        <EmptyState title="Select at least one workspace" />
      ) : !res ? (
        <EmptyState title="Enter the exchange rates">Average and closing rates into {pres} are needed for: {view.missing.join(", ")}.</EmptyState>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              {REPORTS.map((r) => (
                <a key={r.key} href={`/app/finance/consolidation?${withReport(r.key)}`} className={cn("rounded-full border px-3 py-1 text-xs font-medium transition", report === r.key ? "border-ink bg-ink text-paper" : "border-line hover:border-ink")}>
                  {r.label}
                </a>
              ))}
            </div>
            <a href={`/app/finance/consolidation/export?${withReport(report)}`} className="inline-flex h-9 items-center rounded-full border border-ink/20 px-4 text-sm font-medium hover:border-ink">
              Export CSV
            </a>
          </div>
          <Card title={`${REPORTS.find((r) => r.key === report)?.label} · ${report === "bs" || report === "tb" ? `as at ${formatDate(q.to)}` : `${formatDate(q.from)} – ${formatDate(q.to)}`} · ${pres}`}>
            <div className="-mx-5 -my-5">{statement(res)}</div>
          </Card>
          <div className="mt-3 flex flex-wrap gap-2">
            {report === "bs" && (
              <p className={cn("inline-flex rounded-full px-3 py-1 text-sm font-medium", res.bs.balanced ? "bg-mint/70" : "bg-signal/10 text-signal")}>
                {res.bs.balanced ? "✓" : "✗"} Assets {money(res.bs.totals.assets.total)} = liabilities + equity {money(res.bs.totals.liabilities.total + res.bs.totals.equity.total)}
              </p>
            )}
            {report === "tb" && (
              <p className={cn("inline-flex rounded-full px-3 py-1 text-sm font-medium", res.tb.balanced ? "bg-mint/70" : "bg-signal/10 text-signal")}>
                {res.tb.balanced ? "✓" : "✗"} Debits {money(res.tb.debit)} = credits {money(res.tb.credit)}
              </p>
            )}
            {res.unknownElimKeys.length > 0 && <p className="text-xs text-signal">Some eliminations reference lines that no longer exist and were ignored.</p>}
          </div>

          <Card title="Intercompany eliminations" className="mt-6">
            <p className="mb-4 max-w-3xl text-sm text-ink-soft">
              Remove balances between group entities (for example intercompany sales and purchases, or a receivable and its matching payable) so they are not double counted. Entries are in {pres}, balanced, and apply to the period {formatDate(q.from)} – {formatDate(q.to)} for this workspace selection.
            </p>
            {view.eliminations.length > 0 && (
              <ul className="mb-6 space-y-3 text-sm">
                {view.eliminations.map((e) => (
                  <li key={e.id} className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-line px-4 py-3">
                    <div>
                      <p className="font-medium">{e.memo}</p>
                      <ul className="mt-1 text-xs text-ink-soft">
                        {e.lines.map((l, i) => (
                          <li key={i}>
                            {view.targets.find((t) => t.key === l.key)?.label ?? l.key} · {l.debit ? `Dr ${money(l.debit)}` : `Cr ${money(l.credit)}`}
                          </li>
                        ))}
                      </ul>
                    </div>
                    <ConfirmAction action={deleteEliminationAction} fields={{ id: e.id }} confirm="Remove this elimination?" variant="danger" className="h-7 px-3 text-xs">
                      Remove
                    </ConfirmAction>
                  </li>
                ))}
              </ul>
            )}
            <ActionForm action={addEliminationAction} className="space-y-3">
              {view.selected.map((o) => (
                <input key={o.id} type="hidden" name="org" value={o.id} />
              ))}
              <input type="hidden" name="cur" value={pres} />
              <input type="hidden" name="from" value={q.from} />
              <input type="hidden" name="to" value={q.to} />
              <Input label="Description" name="memo" placeholder="e.g. Eliminate intercompany sales to Gulf LLC" required />
              <div className="space-y-2">
                {Array.from({ length: 6 }, (_, i) => (
                  <div key={i} className="grid grid-cols-[minmax(0,1fr)_120px_120px] gap-2">
                    <select name={`key_${i}`} aria-label={`Line ${i + 1}`} defaultValue="" className="h-9 min-w-0 rounded-xl border border-line bg-paper/60 px-2 text-sm">
                      <option value="">— Line {i + 1} —</option>
                      {view.targets.map((t) => (
                        <option key={t.key} value={t.key}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                    <input name={`dr_${i}`} inputMode="decimal" placeholder="Debit" aria-label={`Debit ${i + 1}`} className="h-9 rounded-xl border border-line bg-paper/60 px-3 text-sm" />
                    <input name={`cr_${i}`} inputMode="decimal" placeholder="Credit" aria-label={`Credit ${i + 1}`} className="h-9 rounded-xl border border-line bg-paper/60 px-3 text-sm" />
                  </div>
                ))}
              </div>
              <SubmitButton>Add elimination</SubmitButton>
            </ActionForm>
          </Card>
        </>
      )}
    </>
  );
}
