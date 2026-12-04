import { formatMoney, formatPeriod } from "@/lib/format";
import type { Form16 } from "@/lib/payroll-form16";
import { fyLabel, fyPeriods } from "@/lib/statutory-in";

export type Form16Party = {
  org: { name: string; address: string | null; tan: string | null; pan: string | null };
  employee: { name: string; code: string; pan: string | null; designation: string };
};

const row = "flex justify-between gap-4 border-b border-line/60 py-1.5 text-sm";
const head = "mb-1 mt-5 font-display text-base font-semibold";

function Line({ label, value, strong, indent, c }: { label: React.ReactNode; value: number | string; strong?: boolean; indent?: boolean; c: string }) {
  return (
    <div className={`${row} ${strong ? "font-semibold" : ""}`}>
      <span className={indent ? "pl-4 text-ink-soft" : ""}>{label}</span>
      <span className="tabular-nums">{typeof value === "number" ? formatMoney(value, c) : value}</span>
    </div>
  );
}

/** Printable Form 16 / Form 130 — Part A summary and Part B computation (reference copy generated from payroll). */
export function Form16Document({ form, party, currency, pageBreak = false }: { form: Form16; party: Form16Party; currency: string; pageBreak?: boolean }) {
  const m = (n: number) => formatMoney(n, currency);
  const t = form.tax;
  const periods = fyPeriods(form.fy);
  const verifiedNote =
    form.regime === "new"
      ? "New tax regime (section 115BAC): only the standard deduction and employer NPS are allowed."
      : form.declarationStatus === "verified"
        ? "Old tax regime, using investment amounts verified by HR."
        : "Old tax regime. Investment amounts are as declared and not yet verified by HR.";

  return (
    <article className={`rounded-[20px] border border-line bg-card p-8 print:rounded-none print:border-0 print:p-0 ${pageBreak ? "break-after-page print:break-after-page" : ""}`}>
      <header className="border-b border-line pb-5">
        <p className="font-mono text-[11px] tracking-widest text-ink-mute uppercase">
          {form.formName} · {form.yearLabel} · FY {fyLabel(form.fy)}
        </p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Certificate of tax deducted at source on salary</h1>
        <p className="mt-2 rounded-xl bg-butter/40 px-3 py-2 text-xs text-ink">
          Reference copy built from payroll{form.provisional ? " — provisional, the financial year is still running" : ""}. The official <b>Part A</b> must be downloaded from TRACES (traces.gov.in) after the quarterly TDS statements are filed and
          is the document to issue to the employee. Amounts here are estimates for review. {form.note}
        </p>
      </header>

      <section className="border-b border-line py-4">
        <h2 className="mb-2 font-display text-base font-semibold">Part A — summary</h2>
        <div className="grid gap-4 text-sm sm:grid-cols-2">
          <div>
            <p className="text-xs tracking-wide text-ink-mute uppercase">Deductor (employer)</p>
            <p className="font-medium">{party.org.name}</p>
            {party.org.address && <p className="text-ink-soft whitespace-pre-line">{party.org.address}</p>}
            <p className="mt-1 font-mono text-xs">TAN {party.org.tan ?? "—"} · PAN {party.org.pan ?? "—"}</p>
          </div>
          <div>
            <p className="text-xs tracking-wide text-ink-mute uppercase">Deductee (employee)</p>
            <p className="font-medium">
              {party.employee.name} <span className="font-mono text-xs text-ink-mute">{party.employee.code}</span>
            </p>
            <p className="text-ink-soft">{party.employee.designation}</p>
            <p className="mt-1 font-mono text-xs">PAN {party.employee.pan ?? "—"}</p>
            <p className="mt-1 text-xs text-ink-soft">
              Period: {formatPeriod(periods[0])} – {formatPeriod(periods[11])}
            </p>
          </div>
        </div>
        <table className="mt-3 w-full text-sm">
          <thead>
            <tr className="text-left text-ink-soft">
              <th className="py-1 font-medium">Quarter</th>
              <th className="py-1 text-right font-medium">Salary paid</th>
              <th className="py-1 text-right font-medium">Tax deducted</th>
              <th className="py-1 text-right font-medium">Challan / receipt no.</th>
            </tr>
          </thead>
          <tbody>
            {form.quarters.map((q) => (
              <tr key={q.key} className="border-t border-line/60">
                <td className="py-1.5">{q.label}</td>
                <td className="py-1.5 text-right tabular-nums">{m(q.paid)}</td>
                <td className="py-1.5 text-right tabular-nums">{m(q.tds)}</td>
                <td className="py-1.5 text-right text-xs text-ink-mute">From TRACES</td>
              </tr>
            ))}
            <tr className="border-t border-line font-semibold">
              <td className="py-1.5">Total</td>
              <td className="py-1.5 text-right tabular-nums">{m(form.quarters.reduce((s, q) => s + q.paid, 0))}</td>
              <td className="py-1.5 text-right tabular-nums">{m(form.tdsDeducted)}</td>
              <td />
            </tr>
          </tbody>
        </table>
      </section>

      <section className="py-2">
        <h2 className="mt-3 font-display text-base font-semibold">Part B — computation of income and tax</h2>
        <p className="mb-1 text-xs text-ink-soft">{verifiedNote}</p>

        <h3 className={head}>1. Gross salary</h3>
        {form.components.map((c) => (
          <Line c={currency} key={c.code} label={c.label} value={c.amount} indent />
        ))}
        <Line c={currency} label="(a) Salary as per section 17(1)" value={t.grossSalary} />
        <Line c={currency} label="(b) Value of perquisites, section 17(2)" value={0} />
        <Line c={currency} label="(c) Profits in lieu of salary, section 17(3)" value={0} />
        <Line c={currency} label="Total gross salary" value={t.grossSalary} strong />

        <h3 className={head}>2. Allowances exempt under section 10</h3>
        {t.hra && <Line c={currency} label={`House rent allowance 10(13A) — least of HRA ${m(t.hra.received)}, rent − 10% of basic ${m(t.hra.rentLessTenPct)}, 50%/40% of basic ${m(t.hra.salaryLimit)}`} value={t.hra.exempt} indent />}
        {t.lta > 0 && <Line c={currency} label="Leave travel concession 10(5)" value={t.lta} indent />}
        <Line c={currency} label="Total exempt allowances" value={t.exemptions} strong />
        <Line c={currency} label="Net salary (1 − 2)" value={t.netSalary} />

        <h3 className={head}>3. Deductions under section 16</h3>
        <Line c={currency} label="Standard deduction 16(ia)" value={t.standardDeduction} indent />
        {t.professionalTax > 0 && <Line c={currency} label="Tax on employment (professional tax) 16(iii)" value={t.professionalTax} indent />}
        <Line c={currency} label="Income chargeable under the head Salaries" value={t.incomeFromSalary} strong />
        {t.housePropertyLoss > 0 && <Line c={currency} label="Loss from house property — home-loan interest 24(b)" value={-t.housePropertyLoss} />}
        <Line c={currency} label="Gross total income" value={t.grossTotalIncome} strong />

        <h3 className={head}>4. Deductions under Chapter VI-A</h3>
        {t.deductions.length === 0 && <Line c={currency} label="None" value={0} indent />}
        {t.deductions.map((d) => (
          <Line c={currency} key={d.code} label={`${d.label} — ${d.section}`} value={d.amount} indent />
        ))}
        <Line c={currency} label="Total deductions under Chapter VI-A" value={t.totalDeductions} strong />
        <Line c={currency} label="Total taxable income (rounded to ₹10, section 288A)" value={t.taxableIncome} strong />

        <h3 className={head}>5. Tax</h3>
        <Line c={currency} label="Tax on total income" value={t.slabTax} />
        {t.rebate87A > 0 && <Line c={currency} label="Less: rebate under section 87A" value={-t.rebate87A} indent />}
        {t.marginalRelief87A > 0 && <Line c={currency} label="Less: marginal relief on the 87A limit" value={-t.marginalRelief87A} indent />}
        {t.surcharge > 0 && <Line c={currency} label={`Add: surcharge (${t.surchargeRate}%)${t.surchargeMarginalRelief > 0 ? `, after marginal relief of ${m(t.surchargeMarginalRelief)}` : ""}`} value={t.surcharge} indent />}
        <Line c={currency} label="Add: health & education cess (4%)" value={t.cess} indent />
        <Line c={currency} label="Tax payable (rounded to ₹10, section 288B)" value={t.totalTax} strong />
        <Line c={currency} label="Relief under section 89" value={0} indent />
        <Line c={currency} label="Tax deducted at source" value={form.tdsDeducted} />
        <Line c={currency} label={form.provisional ? "Balance so far (provisional — the year is not complete)" : form.balance >= 0 ? "Balance tax payable" : "Excess TDS (refundable on filing)"} value={Math.abs(form.balance)} strong />

        <h3 className={head}>6. Month by month</h3>
        {form.months.length === 0 ? (
          <p className="py-2 text-sm text-ink-soft">No paid payroll runs for this employee in FY {fyLabel(form.fy)}.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-ink-soft">
                <th className="py-1 font-medium">Month</th>
                <th className="py-1 text-right font-medium">Gross salary</th>
                <th className="py-1 text-right font-medium">TDS</th>
              </tr>
            </thead>
            <tbody>
              {form.months.map((mo) => (
                <tr key={mo.period} className="border-t border-line/60">
                  <td className="py-1.5">{formatPeriod(mo.period)}</td>
                  <td className="py-1.5 text-right tabular-nums">{m(mo.gross)}</td>
                  <td className="py-1.5 text-right tabular-nums">{m(mo.tds)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <p className="border-t border-line pt-4 text-xs text-ink-mute">
        Computed from paid payroll runs in this app; reimbursements are excluded. Salary from a previous employer and other income are not included. Verify against Form 26AS / the Annual Information Statement before relying on it.
      </p>
    </article>
  );
}
