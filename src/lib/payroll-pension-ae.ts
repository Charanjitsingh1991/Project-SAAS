/**
 * UAE pension schemes for payroll (pure; amounts in fils, AED = 100). Estimates for payroll review.
 *
 * - GPSSA (UAE nationals outside Abu Dhabi), Federal Decree-Law 57/2023: employee 11%; employer 12.5% (15% at a contribution salary
 *   of AED 20,000+); bounded AED 3,000–70,000. https://u.ae/en/information-and-services/jobs/Sector-of-employment/working-in-uae-government-sector/pensions-and-social-security-for-uae-citizens
 * - ADPF (UAE nationals working in Abu Dhabi), Law 2 of 2000 as amended by Law 18 of 2023: employer 15%; employee 11% for members
 *   joining on or after 31 Oct 2023 (cap AED 100,000), 5% for earlier members (cap AED 150,000). No government share is published.
 *   https://www.mediaoffice.abudhabi/en/government-affairs/abu-dhabi-pension-fund-amends-retirement-law-and-introduces-new-benefits/
 *   https://pensions.ae/abu-dhabi-pension-fund/
 * - GCC nationals in the UAE (Unified Insurance Extension): contributions follow the home-country scheme; the UAE employer pays no more
 *   than the employer share it pays for UAE nationals and the employee pays the difference.
 *   https://www.gpssa.gov.ae/pages/en/services/gcc-overview (rates, bases) and https://pensions.ae/gcc-nationals-pension/ ;
 *   salary caps: GOSI (SAR 45,000), PIFSS (KWD 2,750), SIO (BHD 4,000), Oman SPF (OMR 3,000), GRSIA (QAR 6,000 housing / QAR 100,000 total).
 * Foreign-currency caps are converted at the official USD pegs (KWD floats; edit CAP_RATE_AED when needed).
 */

const AED = 100;

export const PENSION_SCHEMES = ["gpssa", "adpf", "gcc_sa", "gcc_kw", "gcc_bh", "gcc_om", "gcc_qa", "none"] as const;
export type PensionScheme = (typeof PENSION_SCHEMES)[number];

export const PENSION_SCHEME_LABELS: Record<PensionScheme, string> = {
  gpssa: "GPSSA (UAE federal pension)",
  adpf: "ADPF (Abu Dhabi Pension Fund)",
  gcc_sa: "GCC — Saudi GOSI",
  gcc_kw: "GCC — Kuwait PIFSS",
  gcc_bh: "GCC — Bahrain SIO",
  gcc_om: "GCC — Oman Social Protection Fund",
  gcc_qa: "GCC — Qatar GRSIA",
  none: "No pension scheme",
};

export const isPensionScheme = (v: string | null | undefined): v is PensionScheme => !!v && (PENSION_SCHEMES as readonly string[]).includes(v);

/** GCC nationality → scheme. */
export const GCC_NATIONALITY_SCHEME: Record<string, PensionScheme> = { SA: "gcc_sa", KW: "gcc_kw", BH: "gcc_bh", OM: "gcc_om", QA: "gcc_qa" };

export const isGccScheme = (s: PensionScheme) => s.startsWith("gcc_");

export const GPSSA = {
  employeeRate: 0.11,
  employerRate: 0.125,
  employerRateHigh: 0.15,
  highThreshold: 20_000 * AED,
  minSalary: 3_000 * AED,
  maxSalary: 70_000 * AED,
};

export const ADPF = {
  employerRate: 0.15,
  employeeRateNew: 0.11,
  employeeRateLegacy: 0.05,
  /** Members insured before this date keep the 5% employee rate and the higher cap. */
  newMemberFrom: "2023-10-31",
  maxSalaryNew: 100_000 * AED,
  maxSalaryLegacy: 150_000 * AED,
};

/** Units of AED per unit of home currency (USD pegs: AED 3.6725; SAR 3.75; QAR 3.64; BHD 0.376; OMR 0.3845; KWD ≈ 3.26 USD). */
export const CAP_RATE_AED = { SAR: 3.6725 / 3.75, QAR: 3.6725 / 3.64, BHD: 3.6725 / 0.376, OMR: 3.6725 / 0.3845, KWD: 11.95 };
const cap = (amount: number, cur: keyof typeof CAP_RATE_AED) => Math.round(amount * CAP_RATE_AED[cur] * AED);

export type ContractSalary = { basic: number; housing: number; transport: number; other: number };

export type PensionResult = {
  scheme: PensionScheme;
  label: string;
  /** Contribution salary actually used (fils). */
  base: number;
  employee: number;
  employer: number;
  /** Government share (not part of payroll). */
  government: number;
  employeeRate: number;
  employerRate: number;
  note: string;
};

const NONE: Omit<PensionResult, "scheme" | "label" | "note"> = { base: 0, employee: 0, employer: 0, government: 0, employeeRate: 0, employerRate: 0 };

/** Employer share the UAE pays for a national on the same salary — the ceiling for GCC employer contributions. */
export function gpssaEmployerRate(base: number) {
  return base >= GPSSA.highThreshold ? GPSSA.employerRateHigh : GPSSA.employerRate;
}

export function gpssaContribution(contractSalary: number) {
  if (contractSalary <= 0) return { base: 0, employee: 0, employer: 0 };
  const base = Math.min(Math.max(contractSalary, GPSSA.minSalary), GPSSA.maxSalary);
  return { base, employee: Math.round(base * GPSSA.employeeRate), employer: Math.round(base * gpssaEmployerRate(base)) };
}

const pct = (r: number) => `${+(r * 100).toFixed(2)}%`;

/** Where a national works decides GPSSA vs ADPF; GCC nationals follow their home scheme; others have none. */
export function suggestPensionScheme(a: { nationality: string | null | undefined; workEmirate: string | null | undefined }): PensionScheme {
  const nat = (a.nationality ?? "").toUpperCase();
  if (nat === "AE") return /abu\s*dhabi/i.test(a.workEmirate ?? "") ? "adpf" : "gpssa";
  return GCC_NATIONALITY_SCHEME[nat] ?? "none";
}

/** Emirate named in the employee's work location, falling back to the workspace region. */
export function workEmirateOf(workLocation: string | null | undefined, orgState: string | null | undefined, regions: readonly string[]) {
  const text = (s: string | null | undefined) => regions.find((r) => new RegExp(`\\b${r.replace(/\s+/g, "\\s*")}\\b`, "i").test(s ?? ""));
  return text(workLocation) ?? text(orgState) ?? null;
}

/** Scheme in force: the employee's explicit choice, otherwise the suggestion from nationality and work emirate. */
export function effectivePensionScheme(explicit: string | null | undefined, a: { nationality: string | null | undefined; workEmirate: string | null | undefined }): PensionScheme {
  return isPensionScheme(explicit) ? explicit : suggestPensionScheme(a);
}

/** Monthly contribution on the full (unprorated) contract salary. `joinDate` decides ADPF legacy vs new member; `period` is YYYY-MM. */
export function pensionContribution(scheme: PensionScheme, c: ContractSalary, ctx: { joinDate: string; period: string }): PensionResult {
  const total = c.basic + c.housing + c.transport + c.other;
  const label = PENSION_SCHEME_LABELS[scheme];
  if (scheme === "none" || total <= 0) return { scheme, label, ...NONE, note: scheme === "none" ? "No pension scheme applies." : "No contract salary." };

  if (scheme === "gpssa") {
    const g = gpssaContribution(total);
    const er = gpssaEmployerRate(g.base);
    return { scheme, label, base: g.base, employee: g.employee, employer: g.employer, government: 0, employeeRate: GPSSA.employeeRate, employerRate: er, note: `GPSSA: ${pct(GPSSA.employeeRate)} employee, ${pct(er)} employer on AED ${Math.round(g.base / AED).toLocaleString("en-AE")} (bounded 3,000–70,000).` };
  }

  if (scheme === "adpf") {
    const legacy = ctx.joinDate < ADPF.newMemberFrom;
    const base = Math.min(total, legacy ? ADPF.maxSalaryLegacy : ADPF.maxSalaryNew);
    const eeRate = legacy ? ADPF.employeeRateLegacy : ADPF.employeeRateNew;
    return {
      scheme, label, base,
      employee: Math.round(base * eeRate),
      employer: Math.round(base * ADPF.employerRate),
      government: 0,
      employeeRate: eeRate,
      employerRate: ADPF.employerRate,
      note: `ADPF ${legacy ? "(member before 31 Oct 2023)" : "(new member)"}: ${pct(eeRate)} employee, ${pct(ADPF.employerRate)} employer on AED ${Math.round(base / AED).toLocaleString("en-AE")} (cap AED ${(legacy ? 150_000 : 100_000).toLocaleString("en-AE")}).`,
    };
  }

  // GCC unified extension: home-country rates and base; employer share capped at the UAE-national employer share.
  let base: number;
  let eeRate: number;
  let erRate: number;
  let extraEmployee = 0; // Kuwait: +2.5% on the first KWD 1,500
  let name: string;
  const year = Number(ctx.period.slice(0, 4));
  switch (scheme) {
    case "gcc_sa":
      name = "Saudi GOSI";
      base = Math.min(c.basic + c.housing, cap(45_000, "SAR"));
      eeRate = 0.09;
      erRate = 0.09;
      break;
    case "gcc_kw": {
      name = "Kuwait PIFSS";
      base = Math.min(total, cap(2_750, "KWD"));
      eeRate = 0.075;
      erRate = 0.11;
      extraEmployee = Math.round(Math.min(base, cap(1_500, "KWD")) * 0.025);
      break;
    }
    case "gcc_bh":
      name = "Bahrain SIO";
      base = Math.min(total, cap(4_000, "BHD"));
      eeRate = 0.07;
      // Private-sector employer rate steps up every January: 14% (2025), 15% (2026), 16% (2027), 17% (2028+).
      erRate = year >= 2028 ? 0.17 : year === 2027 ? 0.16 : year === 2026 ? 0.15 : 0.14;
      break;
    case "gcc_om":
      name = "Oman SPF";
      base = Math.min(total, cap(3_000, "OMR"));
      eeRate = 0.075;
      erRate = 0.11;
      break;
    default:
      name = "Qatar GRSIA";
      // Basic + social + housing allowance (housing counted up to QAR 6,000); UAE transport/other allowances are not insurable.
      base = Math.min(c.basic + Math.min(c.housing, cap(6_000, "QAR")), cap(100_000, "QAR"));
      eeRate = 0.07;
      erRate = 0.14;
  }
  const ceiling = gpssaEmployerRate(base);
  const employerRate = Math.min(erRate, ceiling);
  const employer = Math.round(base * employerRate);
  // The employee pays his own share plus any employer share above the UAE ceiling.
  const employee = Math.round(base * eeRate) + extraEmployee + Math.round(base * (erRate - employerRate));
  return {
    scheme, label, base, employee, employer, government: 0,
    employeeRate: base > 0 ? employee / base : 0,
    employerRate,
    note: `${name} via the GCC unified extension: ${pct(eeRate)}${extraEmployee ? " + 2.5% on the first KWD 1,500" : ""} employee, ${pct(erRate)} employer on AED ${Math.round(base / AED).toLocaleString("en-AE")}${erRate > employerRate ? `; employer share limited to ${pct(employerRate)} (UAE-national ceiling), employee pays the rest` : ""}.`,
  };
}
