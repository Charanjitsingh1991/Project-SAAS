/** Payroll area navigation, shared by every payroll page so new sections show up everywhere. */
export type PayrollTab = "runs" | "loans" | "settlements" | "declarations" | "tax" | "pension" | "settings";

export function payrollTabs(country: "IN" | "AE", active: PayrollTab) {
  const all: { key: PayrollTab; href: string; label: string; only?: "IN" | "AE" }[] = [
    { key: "runs", href: "/app/payroll", label: "Runs" },
    { key: "loans", href: "/app/payroll/loans", label: "Loans & advances" },
    { key: "settlements", href: "/app/payroll/settlements", label: "Final settlements" },
    { key: "declarations", href: "/app/payroll/declarations", label: "Declarations", only: "IN" },
    { key: "tax", href: "/app/payroll/tax-statements", label: "Form 16", only: "IN" },
    { key: "pension", href: "/app/payroll/pension-report", label: "Pension report", only: "AE" },
    { key: "settings", href: "/app/payroll/employee-settings", label: "Employee settings" },
  ];
  return all.filter((t) => !t.only || t.only === country).map(({ key, href, label }) => ({ href, label, active: key === active }));
}
