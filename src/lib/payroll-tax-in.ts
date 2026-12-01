/**
 * India salary-income tax engine (pure; every amount in paise). Old and new regimes, per financial year.
 * Amounts are estimates for payroll review, not tax advice.
 *
 * Sources (Income-tax Department / Finance Acts):
 * - Slabs, rebate, surcharge, cess: Finance Act 2025 (FY 2025-26, AY 2026-27) — https://incometaxindia.gov.in/Pages/tools/tax-rates.aspx ;
 *   Union Budget 2026-27 (1 Feb 2026) left all slabs, rebates and the standard deduction unchanged for FY 2026-27 —
 *   https://www.thehindubusinessline.com/economy/budget/budget-2026-no-change-in-income-tax-slabs-new-i-t-act-takes-effect-from-april-1/article70577893.ece
 * - New regime s.115BAC; 87A rebate ₹60,000 up to ₹12L taxable income (marginal relief above), standard deduction ₹75,000;
 *   old regime: 87A rebate ₹12,500 up to ₹5L, standard deduction ₹50,000.
 * - Section 288A / 288B: total income and tax rounded to the nearest ₹10.
 * - Salary TDS u/s 192: tax on estimated annual income spread over the months left in the year.
 * - HRA s.10(13A) / Rule 2A (FY 2025-26) and Rule 279 of the Income-tax Rules 2026 (FY 2026-27: 50% limit also for Bengaluru,
 *   Hyderabad, Pune, Ahmedabad) — https://taxclue.in/news/hra-exemption-hyderabad-pune-ahmedabad-and-bengaluru-join-the-50-list-under-the-income
 * - From 1 Apr 2026 the Income-tax Act 2025 renumbers sections (87A→156, 80C→123, …); labels here use the familiar 1961-Act numbers.
 */

const R = 100;

export type Regime = "new" | "old";
export type AgeCategory = "general" | "senior" | "super_senior";

/** [slab upper bound in rupees, rate %]. */
type Slab = readonly [number, number];
/** [income above this many rupees, surcharge %]. */
type SurchargeBand = readonly [number, number];

type RegimeConfig = {
  slabs: Slab[];
  standardDeduction: number; // rupees
  rebate: { incomeLimit: number; max: number; marginalRelief: boolean }; // rupees
  surcharge: SurchargeBand[];
  /** Employer NPS (80CCD(2)) cap as % of basic + DA. */
  employerNpsPct: number;
  /** Section 16(iii) professional tax, HRA/LTA exemptions and Chapter VI-A (other than 80CCD(2)) are allowed. */
  allowsDeductions: boolean;
};

export type TaxYearConfig = {
  fy: number; // financial year start, e.g. 2025 = FY 2025-26
  cessPct: number;
  new: RegimeConfig;
  old: RegimeConfig & { slabsByAge: Record<AgeCategory, Slab[]> };
  limits: {
    sec80C: number;
    nps1B: number;
    d: { self: number; selfSenior: number; parents: number; parentsSenior: number };
    homeLoanInterest: number;
  };
  /** Places where HRA exemption uses 50% of salary (all others 40%). */
  hraMetroCities: string[];
};

const OLD_SLABS: Record<AgeCategory, Slab[]> = {
  general: [[2_50_000, 0], [5_00_000, 5], [10_00_000, 20], [Infinity, 30]],
  senior: [[3_00_000, 0], [5_00_000, 5], [10_00_000, 20], [Infinity, 30]],
  super_senior: [[5_00_000, 0], [10_00_000, 20], [Infinity, 30]],
};

const BASE_2025: TaxYearConfig = {
  fy: 2025,
  cessPct: 4,
  new: {
    slabs: [[4_00_000, 0], [8_00_000, 5], [12_00_000, 10], [16_00_000, 15], [20_00_000, 20], [24_00_000, 25], [Infinity, 30]],
    standardDeduction: 75_000,
    rebate: { incomeLimit: 12_00_000, max: 60_000, marginalRelief: true },
    surcharge: [[50_00_000, 10], [1_00_00_000, 15], [2_00_00_000, 25]],
    employerNpsPct: 14,
    allowsDeductions: false,
  },
  old: {
    slabs: OLD_SLABS.general,
    slabsByAge: OLD_SLABS,
    standardDeduction: 50_000,
    rebate: { incomeLimit: 5_00_000, max: 12_500, marginalRelief: false },
    surcharge: [[50_00_000, 10], [1_00_00_000, 15], [2_00_00_000, 25], [5_00_00_000, 37]],
    employerNpsPct: 10,
    allowsDeductions: true,
  },
  limits: {
    sec80C: 1_50_000,
    nps1B: 50_000,
    d: { self: 25_000, selfSenior: 50_000, parents: 25_000, parentsSenior: 50_000 },
    homeLoanInterest: 2_00_000,
  },
  hraMetroCities: ["Delhi", "Mumbai", "Kolkata", "Chennai"],
};

/** Add a new financial year here (copy the previous one and change what the Finance Act changed). */
export const TAX_YEARS: Record<number, TaxYearConfig> = {
  2025: BASE_2025,
  // FY 2026-27: slabs unchanged by Budget 2026; Rule 279 (IT Rules 2026) widens the 50% HRA list to eight cities.
  2026: { ...BASE_2025, fy: 2026, hraMetroCities: ["Delhi", "Mumbai", "Kolkata", "Chennai", "Hyderabad", "Pune", "Ahmedabad", "Bengaluru"] },
};

/** Config for a financial year; years outside the table use the nearest configured one. */
export function taxYearConfig(fy: number): TaxYearConfig {
  const years = Object.keys(TAX_YEARS).map(Number).sort((a, b) => a - b);
  const pick = [...years].reverse().find((y) => y <= fy) ?? years[0];
  return TAX_YEARS[pick];
}

/* ───────── financial-year helpers ───────── */

export function fyOfPeriod(period: string) {
  const [y, m] = period.split("-").map(Number);
  return m >= 4 ? y : y - 1;
}

/** Months of the financial year left including `period` (April = 12 … March = 1). */
export function monthsRemainingInFy(period: string) {
  const m = Number(period.split("-")[1]);
  return m >= 4 ? 12 - (m - 4) : 3 - m + 1;
}

/** Age bracket for old-regime slabs: age reached at any time during the year (by 31 March). */
export function ageCategory(dob: string | null | undefined, fy: number): AgeCategory {
  if (!dob || !/^\d{4}-\d{2}-\d{2}$/.test(dob)) return "general";
  const age = fy + 1 - Number(dob.slice(0, 4)) - (dob.slice(5) > "03-31" ? 1 : 0);
  return age >= 80 ? "super_senior" : age >= 60 ? "senior" : "general";
}

/* ───────── slab tax, rebate, surcharge, cess ───────── */

function slabTax(slabs: Slab[], income: number) {
  let tax = 0;
  let lower = 0;
  for (const [upper, rate] of slabs) {
    const top = upper * R;
    if (income > lower) tax += ((Math.min(income, top) - lower) * rate) / 100;
    lower = top;
  }
  return tax;
}

const roundTo10Rupees = (paise: number) => Math.round(paise / (10 * R)) * 10 * R;

export type IncomeTax = {
  taxableIncome: number;
  slabTax: number;
  rebate87A: number;
  marginalRelief87A: number;
  taxAfterRebate: number;
  surchargeRate: number;
  surcharge: number;
  surchargeMarginalRelief: number;
  cess: number;
  total: number;
};

/** Tax on a taxable income (paise): slabs → 87A rebate (+marginal relief) → surcharge (+marginal relief) → 4% cess. */
export function taxOnIncome(fy: number, regime: Regime, age: AgeCategory, taxable: number): IncomeTax {
  const cfg = taxYearConfig(fy);
  const rc = regime === "new" ? cfg.new : cfg.old;
  const slabs = regime === "new" ? cfg.new.slabs : cfg.old.slabsByAge[age];
  const income = roundTo10Rupees(Math.max(0, taxable)); // s.288A
  const base = slabTax(slabs, income);

  let rebate = 0;
  let relief87A = 0;
  if (income <= rc.rebate.incomeLimit * R) rebate = Math.min(base, rc.rebate.max * R);
  else if (rc.rebate.marginalRelief) relief87A = Math.max(0, base - (income - rc.rebate.incomeLimit * R));
  const afterRebate = base - rebate - relief87A;

  let rate = 0;
  let threshold = 0;
  let prevRate = 0;
  for (const [above, r] of rc.surcharge) {
    if (income > above * R) {
      prevRate = rate;
      rate = r;
      threshold = above * R;
    }
  }
  let surcharge = (afterRebate * rate) / 100;
  let surchargeRelief = 0;
  if (rate > 0) {
    // Marginal relief: tax + surcharge may not exceed the tax at the threshold plus the income above it.
    const atThreshold = slabTax(slabs, threshold);
    const capTotal = atThreshold + (atThreshold * prevRate) / 100 + (income - threshold);
    if (afterRebate + surcharge > capTotal) {
      surchargeRelief = afterRebate + surcharge - capTotal;
      surcharge = Math.max(0, capTotal - afterRebate);
    }
  }
  const cess = ((afterRebate + surcharge) * cfg.cessPct) / 100;
  const total = roundTo10Rupees(afterRebate + surcharge + cess); // s.288B
  return {
    taxableIncome: income,
    slabTax: Math.round(base),
    rebate87A: Math.round(rebate),
    marginalRelief87A: Math.round(relief87A),
    taxAfterRebate: Math.round(afterRebate),
    surchargeRate: rate,
    surcharge: Math.round(surcharge),
    surchargeMarginalRelief: Math.round(surchargeRelief),
    cess: Math.round(cess),
    total,
  };
}

/* ───────── declarations, HRA and Chapter VI-A ───────── */

export const AMOUNT_KEYS = ["sec80C", "nps1B", "nps2", "health80DSelf", "health80DParents", "rentPaid", "homeLoanInterest", "eduLoanInterest", "donations100", "donations50", "lta"] as const;
export type AmountKey = (typeof AMOUNT_KEYS)[number];
export type DeclarationAmounts = Record<AmountKey, number>;
export type DeclarationFlags = {
  selfSenior: boolean;
  parentsSenior: boolean;
  /** Rent paid in a city on the 50% HRA list; null = fall back to the employee's metro setting. */
  rentMetro: boolean | null;
};
export type EffectiveDeclaration = DeclarationAmounts & DeclarationFlags;

export const EMPTY_AMOUNTS: DeclarationAmounts = {
  sec80C: 0, nps1B: 0, nps2: 0, health80DSelf: 0, health80DParents: 0, rentPaid: 0, homeLoanInterest: 0, eduLoanInterest: 0, donations100: 0, donations50: 0, lta: 0,
};
export const EMPTY_DECLARATION: EffectiveDeclaration = { ...EMPTY_AMOUNTS, selfSenior: false, parentsSenior: false, rentMetro: null };

export type HraResult = { received: number; rentPaid: number; rentLessTenPct: number; salaryLimit: number; exempt: number };

/** HRA exemption: least of HRA received, rent paid − 10% of (basic + DA), and 50% (40%) of (basic + DA). Annual figures. */
export function hraExemption(a: { hraReceived: number; basicDa: number; rentPaid: number; metro: boolean }): HraResult {
  const rentLessTenPct = Math.max(0, a.rentPaid - Math.round(a.basicDa * 0.1));
  const salaryLimit = Math.round(a.basicDa * (a.metro ? 0.5 : 0.4));
  const exempt = a.rentPaid > 0 ? Math.max(0, Math.min(a.hraReceived, rentLessTenPct, salaryLimit)) : 0;
  return { received: a.hraReceived, rentPaid: a.rentPaid, rentLessTenPct, salaryLimit, exempt };
}

export type DeductionLine = { code: string; label: string; section: string; amount: number };

/** Chapter VI-A deductions allowed under the regime, each capped to its section limit. */
export function chapterVIA(fy: number, regime: Regime, d: EffectiveDeclaration, basicDa: number, epf: number): DeductionLine[] {
  const cfg = taxYearConfig(fy);
  const lim = cfg.limits;
  const out: DeductionLine[] = [];
  const add = (code: string, label: string, section: string, amount: number) => amount > 0 && out.push({ code, label, section, amount });
  // Employer NPS is allowed in both regimes (14% new / 10% old of basic + DA).
  add("nps2", "Employer contribution to NPS", "80CCD(2)", Math.min(d.nps2, Math.round((basicDa * (regime === "new" ? cfg.new : cfg.old).employerNpsPct) / 100)));
  if (regime === "new") return out;
  add("80c", "Life insurance, PPF, ELSS, EPF, tuition fees, etc.", "80C", Math.min(lim.sec80C * R, d.sec80C + epf));
  add("nps1b", "Additional NPS contribution", "80CCD(1B)", Math.min(lim.nps1B * R, d.nps1B));
  add("80d_self", "Health insurance — self, spouse, children", "80D", Math.min((d.selfSenior ? lim.d.selfSenior : lim.d.self) * R, d.health80DSelf));
  add("80d_parents", "Health insurance — parents", "80D", Math.min((d.parentsSenior ? lim.d.parentsSenior : lim.d.parents) * R, d.health80DParents));
  add("80e", "Interest on education loan", "80E", d.eduLoanInterest);
  add("80g", "Donations (100% + 50% qualifying)", "80G", d.donations100 + Math.round(d.donations50 / 2));
  return out;
}

/* ───────── annual computation ───────── */

export type AnnualTaxInput = {
  fy: number;
  regime: Regime;
  age: AgeCategory;
  grossSalary: number; // salary under s.17(1), excluding reimbursements
  basicDa: number; // annual basic + DA
  hraReceived: number; // annual
  epf: number; // employee PF, annual (counts towards 80C)
  professionalTax: number; // annual
  decl: EffectiveDeclaration;
  /** Employee's own metro setting, used when the declaration doesn't say. */
  metro: boolean;
};

export type AnnualTax = IncomeTax & {
  fy: number;
  regime: Regime;
  grossSalary: number;
  hra: HraResult | null;
  lta: number;
  exemptions: number;
  netSalary: number;
  standardDeduction: number;
  professionalTax: number;
  incomeFromSalary: number;
  housePropertyLoss: number;
  grossTotalIncome: number;
  deductions: DeductionLine[];
  totalDeductions: number;
  /** Tax before any TDS credit: = IncomeTax.total. */
  totalTax: number;
};

export function computeAnnualTax(i: AnnualTaxInput): AnnualTax {
  const cfg = taxYearConfig(i.fy);
  const rc = i.regime === "new" ? cfg.new : cfg.old;
  const old = rc.allowsDeductions;

  const hra = old && i.decl.rentPaid > 0 && i.hraReceived > 0
    ? hraExemption({ hraReceived: i.hraReceived, basicDa: i.basicDa, rentPaid: i.decl.rentPaid, metro: i.decl.rentMetro ?? i.metro })
    : null;
  const lta = old ? i.decl.lta : 0;
  const exemptions = Math.min(i.grossSalary, (hra?.exempt ?? 0) + lta);
  const netSalary = i.grossSalary - exemptions;
  const standardDeduction = Math.min(netSalary, rc.standardDeduction * R);
  const professionalTax = old ? Math.min(i.professionalTax, netSalary - standardDeduction) : 0;
  const incomeFromSalary = Math.max(0, netSalary - standardDeduction - professionalTax);
  // Self-occupied home loan interest (24(b)) is a loss under house property set off against salary — old regime only.
  const housePropertyLoss = old ? Math.min(cfg.limits.homeLoanInterest * R, i.decl.homeLoanInterest) : 0;
  const grossTotalIncome = Math.max(0, incomeFromSalary - housePropertyLoss);
  const lines = chapterVIA(i.fy, i.regime, i.decl, i.basicDa, i.epf);
  // Deductions can't exceed gross total income.
  let room = grossTotalIncome;
  const deductions = lines.map((l) => {
    const amount = Math.min(l.amount, room);
    room -= amount;
    return { ...l, amount };
  }).filter((l) => l.amount > 0);
  const totalDeductions = deductions.reduce((s, l) => s + l.amount, 0);
  const tax = taxOnIncome(i.fy, i.regime, i.age, grossTotalIncome - totalDeductions);
  return {
    ...tax,
    fy: i.fy,
    regime: i.regime,
    grossSalary: i.grossSalary,
    hra,
    lta,
    exemptions,
    netSalary,
    standardDeduction,
    professionalTax,
    incomeFromSalary,
    housePropertyLoss,
    grossTotalIncome,
    deductions,
    totalDeductions,
    totalTax: tax.total,
  };
}

/* ───────── monthly TDS (s.192) ───────── */

export type TdsTotals = { gross: number; basic: number; hra: number; pf: number; pt: number };

export type TdsProjectionInput = {
  fy: number;
  period: string; // YYYY-MM being paid
  regime: Regime;
  age: AgeCategory;
  decl: EffectiveDeclaration;
  metro: boolean;
  /** Earlier months of this FY already on payslips (tds = TDS already deducted). */
  ytd: TdsTotals & { tds: number };
  /** This month's actual figures. */
  current: TdsTotals;
  /** One full recurring month, projected for the months after this one (no one-off bonus). */
  future: TdsTotals;
  /** Payslip months already in `ytd`. */
  ytdMonths?: number;
  /**
   * Employed months of this FY before `period` that have no payslip here (payroll started mid-year). They are assumed to have
   * earned the recurring amount and carried the steady-state TDS, so the tax isn't understated; no opening balances are modelled.
   */
  gapMonths?: number;
};

export type TdsProjection = { tds: number; annual: AnnualTax; monthsRemaining: number; projectedGross: number; alreadyDeducted: number };

/** Annual tax on the projected year, less TDS already deducted, spread over the months left (this one included). */
export function monthlyTds(p: TdsProjectionInput): TdsProjection {
  const months = monthsRemainingInFy(p.period);
  const after = months - 1;
  const gap = Math.max(0, p.gapMonths ?? 0);
  const sum = (k: keyof TdsTotals) => p.ytd[k] + p.future[k] * gap + p.current[k] + p.future[k] * after;
  const annual = computeAnnualTax({
    fy: p.fy,
    regime: p.regime,
    age: p.age,
    grossSalary: sum("gross"),
    basicDa: sum("basic"),
    hraReceived: sum("hra"),
    epf: sum("pf"),
    professionalTax: sum("pt"),
    decl: p.decl,
    metro: p.metro,
  });
  const employedMonths = gap + (p.ytdMonths ?? 0) + months;
  const assumed = gap > 0 ? Math.round(annual.totalTax / employedMonths / R) * R * gap : 0;
  const alreadyDeducted = p.ytd.tds + assumed;
  const remaining = Math.max(0, annual.totalTax - alreadyDeducted);
  const tds = months <= 1 ? remaining : Math.round(remaining / months / R) * R;
  return { tds, annual, monthsRemaining: months, projectedGross: annual.grossSalary, alreadyDeducted };
}
