export type FinanceTab =
  | "overview"
  | "invoices"
  | "credit-notes"
  | "statements"
  | "recurring"
  | "expenses"
  | "bank"
  | "reports"
  | "accounts"
  | "journal"
  | "currencies"
  | "einvoice"
  | "consolidation";

export const FINANCE_TABS = (active: FinanceTab) => [
  { href: "/app/finance", label: "Overview", active: active === "overview" },
  { href: "/app/finance/invoices", label: "Invoices", active: active === "invoices" },
  { href: "/app/finance/credit-notes", label: "Credit notes", active: active === "credit-notes" },
  { href: "/app/finance/statements", label: "Statements", active: active === "statements" },
  { href: "/app/finance/recurring", label: "Recurring", active: active === "recurring" },
  { href: "/app/finance/expenses", label: "Expenses", active: active === "expenses" },
  { href: "/app/finance/bank", label: "Bank", active: active === "bank" },
  { href: "/app/finance/reports", label: "Reports", active: active === "reports" },
  { href: "/app/finance/accounts", label: "Accounts", active: active === "accounts" },
  { href: "/app/finance/journal", label: "Journal", active: active === "journal" },
  { href: "/app/finance/currencies", label: "Currencies", active: active === "currencies" },
  { href: "/app/finance/einvoice", label: "E-invoicing", active: active === "einvoice" },
  { href: "/app/finance/consolidation", label: "Group", active: active === "consolidation" },
];
