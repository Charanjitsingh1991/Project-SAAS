/**
 * Group consolidation of several workspaces (pure, client-safe, no DB).
 *
 * Each entity keeps books in its own functional currency. For a presentation currency and period:
 *  - income / expense accounts are translated at an entered average rate,
 *  - assets and liabilities at an entered closing rate,
 *  - equity accounts and prior-period earnings at an optional historical rate (defaults to the closing rate),
 *  - the difference is shown as a "Currency translation reserve" line in equity so every entity balances.
 * Manual intercompany elimination entries (balanced debit/credit lines in the presentation currency) sit in their own
 * column between the entity columns and the consolidated total.
 */
import type { AccountType } from "./accounting";
import { convertMinor } from "./fx";

export type EntityAccount = {
  /** System key, or a stable key for custom accounts (see lineKey). */
  key: string;
  code: string;
  name: string;
  type: AccountType;
  /** Natural-sign balance: period movement for income/expense, cumulative to the period end for balance-sheet accounts. */
  amount: number;
};

export type EntityInput = {
  id: number;
  name: string;
  /** Functional (base) currency of the workspace. */
  currency: string;
  accounts: EntityAccount[];
  /** Income − expenses accumulated before the period starts (retained earnings brought forward). */
  priorEarnings: number;
};

export type RateSet = { average: number; closing: number; historical?: number | null };

export type EliminationLine = { key: string; debit: number; credit: number };
export type Elimination = { id: number; memo: string; lines: EliminationLine[] };

export const RETAINED_KEY = "__retained";
export const PROFIT_KEY = "__profit";
export const CTA_KEY = "__cta";

/** Consolidation key of an account: its system key, or type + name for custom accounts. */
export function lineKey(systemKey: string | null, type: AccountType, name: string) {
  return systemKey ?? `custom:${type}:${name.trim().toLowerCase()}`;
}

export type CLine = {
  key: string;
  code: string;
  name: string;
  type: AccountType | "special";
  /** One natural-sign amount per entity (same order as `entities`), then eliminations and the consolidated total. */
  byEntity: number[];
  elim: number;
  total: number;
};

export type TbRow = { key: string; code: string; name: string; byEntity: number[]; elim: number; total: number };

export type Consolidation = {
  presentation: string;
  entities: { id: number; name: string; currency: string }[];
  pl: { income: CLine[]; expenses: CLine[]; net: { byEntity: number[]; elim: number; total: number } };
  bs: {
    assets: CLine[];
    liabilities: CLine[];
    equity: CLine[];
    totals: { assets: Col; liabilities: Col; equity: Col };
    balanced: boolean;
  };
  tb: { rows: TbRow[]; debit: number; credit: number; balanced: boolean; entityBalanced: boolean[] };
  /** Entity-currency → presentation rates actually used. */
  rates: Record<string, RateSet>;
  /** Eliminations that referenced an unknown line (ignored). */
  unknownElimKeys: string[];
};

type Col = { byEntity: number[]; elim: number; total: number };

const sumCols = (lines: CLine[], n: number): Col => {
  const byEntity = Array.from({ length: n }, (_, i) => lines.reduce((s, l) => s + l.byEntity[i], 0));
  const elim = lines.reduce((s, l) => s + l.elim, 0);
  return { byEntity, elim, total: byEntity.reduce((s, v) => s + v, 0) + elim };
};

/** Currencies of the entities that need rates (everything except the presentation currency). */
export function currenciesNeedingRates(entities: { currency: string }[], presentation: string) {
  return [...new Set(entities.map((e) => e.currency))].filter((c) => c !== presentation).sort();
}

/** Entity currencies without a usable average and closing rate. */
export function missingRates(entities: { currency: string }[], presentation: string, rates: Record<string, Partial<RateSet>>) {
  return currenciesNeedingRates(entities, presentation).filter((c) => {
    const r = rates[c];
    return !(r?.average && r.average > 0 && r.closing && r.closing > 0);
  });
}

/** Check an elimination entry: known lines, non-negative amounts, one side per line, and debits equal credits. */
export function validateElimination(lines: EliminationLine[], knownKeys: Set<string>): string | null {
  const used = lines.filter((l) => l.debit || l.credit);
  if (used.length < 2) return "An elimination needs at least two lines.";
  for (const l of used) {
    if (!knownKeys.has(l.key)) return "Choose a line from the list for every row.";
    if (!Number.isInteger(l.debit) || !Number.isInteger(l.credit) || l.debit < 0 || l.credit < 0) return "Amounts must be positive.";
    if (l.debit > 0 && l.credit > 0) return "A line is either a debit or a credit, not both.";
  }
  const dr = used.reduce((s, l) => s + l.debit, 0);
  const cr = used.reduce((s, l) => s + l.credit, 0);
  if (dr !== cr) return "Debits and credits must be equal.";
  return null;
}

const isDebitNormal = (t: AccountType | "special") => t === "asset" || t === "expense";

export function consolidate(entities: EntityInput[], rates: Record<string, RateSet>, presentation: string, eliminations: Elimination[]): Consolidation {
  const n = entities.length;
  const rateOf = (cur: string): RateSet => (cur === presentation ? { average: 1, closing: 1, historical: 1 } : (rates[cur] ?? { average: 0, closing: 0, historical: 0 }));
  const tr = (amount: number, cur: string, rate: number) => convertMinor(amount, cur, presentation, rate);

  const meta = new Map<string, { code: string; name: string; type: AccountType }>();
  const cells = new Map<string, number[]>();
  const cta: number[] = [];
  const retained: number[] = [];
  const profit: number[] = [];

  entities.forEach((e, i) => {
    const r = rateOf(e.currency);
    const hist = r.historical || r.closing;
    let assets = 0;
    let liabilities = 0;
    let equity = 0;
    let income = 0;
    let expenses = 0;
    for (const a of e.accounts) {
      if (!meta.has(a.key)) meta.set(a.key, { code: a.code, name: a.name, type: a.type });
      const rate = a.type === "income" || a.type === "expense" ? r.average : a.type === "equity" ? hist : r.closing;
      const v = tr(a.amount, e.currency, rate);
      const row = cells.get(a.key) ?? new Array<number>(n).fill(0);
      row[i] += v;
      cells.set(a.key, row);
      if (a.type === "asset") assets += v;
      else if (a.type === "liability") liabilities += v;
      else if (a.type === "equity") equity += v;
      else if (a.type === "income") income += v;
      else expenses += v;
    }
    const prior = tr(e.priorEarnings, e.currency, hist);
    retained[i] = prior;
    profit[i] = income - expenses;
    cta[i] = assets - liabilities - equity - prior - profit[i];
  });

  // Eliminations: signed (debit − credit) per consolidated line.
  const elimNet = new Map<string, number>();
  const unknown = new Set<string>();
  for (const el of eliminations)
    for (const l of el.lines) {
      if (!meta.has(l.key)) {
        unknown.add(l.key);
        continue;
      }
      elimNet.set(l.key, (elimNet.get(l.key) ?? 0) + l.debit - l.credit);
    }

  const build = (type: AccountType): CLine[] =>
    [...meta.entries()]
      .filter(([, m]) => m.type === type)
      .map(([key, m]) => {
        const byEntity = cells.get(key) ?? new Array<number>(n).fill(0);
        const net = elimNet.get(key) ?? 0;
        const elim = isDebitNormal(type) ? net : -net;
        return { key, code: m.code, name: m.name, type, byEntity, elim, total: byEntity.reduce((s, v) => s + v, 0) + elim };
      })
      .filter((l) => l.byEntity.some((v) => v !== 0) || l.elim !== 0)
      .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));

  const income = build("income");
  const expenses = build("expense");
  const assets = build("asset");
  const liabilities = build("liability");
  const equityAccounts = build("equity");

  const incCol = sumCols(income, n);
  const expCol = sumCols(expenses, n);
  const net = {
    byEntity: incCol.byEntity.map((v, i) => v - expCol.byEntity[i]),
    elim: incCol.elim - expCol.elim,
    total: incCol.total - expCol.total,
  };

  const special = (key: string, name: string, byEntity: number[], elim = 0): CLine => ({ key, code: "", name, type: "special", byEntity, elim, total: byEntity.reduce((s, v) => s + v, 0) + elim });
  const equity: CLine[] = [
    ...equityAccounts,
    special(RETAINED_KEY, "Retained earnings (prior periods)", retained),
    special(PROFIT_KEY, "Profit for the period", net.byEntity, net.elim),
    special(CTA_KEY, "Currency translation reserve", cta),
  ].filter((l) => l.byEntity.some((v) => v !== 0) || l.elim !== 0 || l.key === PROFIT_KEY);

  const totals = { assets: sumCols(assets, n), liabilities: sumCols(liabilities, n), equity: sumCols(equity, n) };
  const balanced = totals.assets.total === totals.liabilities.total + totals.equity.total;

  // Trial balance, debit-positive, at the same rates; each entity column sums to zero thanks to the reserve line.
  const signed = (l: CLine) => ({ debit: isDebitNormal(l.type), l });
  const tbRows: TbRow[] = [...assets, ...liabilities, ...equityAccounts, ...income, ...expenses].map((raw) => {
    const { debit, l } = signed(raw);
    const byEntity = l.byEntity.map((v) => (debit ? v : -v));
    const elim = elimNet.get(l.key) ?? 0;
    return { key: l.key, code: l.code, name: l.name, byEntity, elim, total: byEntity.reduce((s, v) => s + v, 0) + elim };
  });
  const sp = (key: string, name: string, byEntity: number[]): TbRow => ({ key, code: "", name, byEntity, elim: 0, total: byEntity.reduce((s, v) => s + v, 0) });
  const nonZero = (r: TbRow) => r.byEntity.some((v) => v !== 0);
  const rows = [...tbRows, ...[sp(RETAINED_KEY, "Retained earnings brought forward", retained.map((v) => -v)), sp(CTA_KEY, "Currency translation reserve", cta.map((v) => -v))].filter(nonZero)];
  const colSums = entities.map((_, i) => rows.reduce((s, r) => s + r.byEntity[i], 0));
  const elimSum = rows.reduce((s, r) => s + r.elim, 0);
  const debit = rows.reduce((s, r) => s + Math.max(r.total, 0), 0);
  const credit = rows.reduce((s, r) => s + Math.max(-r.total, 0), 0);

  return {
    presentation,
    entities: entities.map((e) => ({ id: e.id, name: e.name, currency: e.currency })),
    pl: { income, expenses, net },
    bs: { assets, liabilities, equity, totals, balanced },
    tb: { rows, debit, credit, balanced: debit === credit && elimSum === 0, entityBalanced: colSums.map((s) => s === 0) },
    rates: Object.fromEntries(entities.map((e) => [e.currency, rateOf(e.currency)])),
    unknownElimKeys: [...unknown],
  };
}

/** Every consolidated line an elimination can reference: account lines of any entity, keyed and labelled. */
export function eliminationTargets(entities: EntityInput[]) {
  const m = new Map<string, { key: string; label: string; type: AccountType }>();
  for (const e of entities) for (const a of e.accounts) if (!m.has(a.key)) m.set(a.key, { key: a.key, label: `${a.code} ${a.name}`, type: a.type });
  return [...m.values()].sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
}

/* ───────────── CSV ───────────── */

const esc = (v: string | number) => {
  const s = String(v);
  const safe = /^[=+\-@]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** Major-unit decimal for CSV (2 decimals; presentation currencies with other digits pass `digits`). */
const dec = (minor: number, digits: number) => (minor / 10 ** digits).toFixed(digits);

export type ConsolidationReport = "pl" | "bs" | "tb";

/** CSV of one consolidated statement: a column per entity (in its presentation-currency translation), eliminations, consolidated. */
export function consolidationCsv(c: Consolidation, report: ConsolidationReport, digits = 2) {
  const head = ["Line", ...c.entities.map((e) => e.name), "Eliminations", `Consolidated (${c.presentation})`];
  const row = (label: string, byEntity: number[], elim: number, total: number) => [label, ...byEntity.map((v) => dec(v, digits)), dec(elim, digits), dec(total, digits)];
  const out: (string | number)[][] = [head];
  const section = (title: string, lines: CLine[]) => {
    out.push([title]);
    for (const l of lines) out.push(row(l.code ? `${l.code} ${l.name}` : l.name, l.byEntity, l.elim, l.total));
  };
  const totalRow = (label: string, col: Col) => out.push(row(label, col.byEntity, col.elim, col.total));
  if (report === "pl") {
    section("Income", c.pl.income);
    totalRow("Total income", sumCols(c.pl.income, c.entities.length));
    section("Expenses", c.pl.expenses);
    totalRow("Total expenses", sumCols(c.pl.expenses, c.entities.length));
    totalRow("Net profit", c.pl.net);
  } else if (report === "bs") {
    section("Assets", c.bs.assets);
    totalRow("Total assets", c.bs.totals.assets);
    section("Liabilities", c.bs.liabilities);
    totalRow("Total liabilities", c.bs.totals.liabilities);
    section("Equity", c.bs.equity);
    totalRow("Total equity", c.bs.totals.equity);
  } else {
    out.push(["Debit-positive; credits are negative"]);
    for (const r of c.tb.rows) out.push(row(r.code ? `${r.code} ${r.name}` : r.name, r.byEntity, r.elim, r.total));
    out.push(["Total debits", ...c.entities.map(() => ""), "", dec(c.tb.debit, digits)]);
    out.push(["Total credits", ...c.entities.map(() => ""), "", dec(c.tb.credit, digits)]);
  }
  return `\uFEFF${out.map((r) => r.map(esc).join(",")).join("\n")}`;
}
