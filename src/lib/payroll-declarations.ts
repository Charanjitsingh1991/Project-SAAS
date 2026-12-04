/**
 * Investment declarations (India): amounts, windows, proof status and which amounts payroll uses in a given month. Pure.
 *
 * Employees declare at the start of the year and TDS follows the declared amounts. They then submit proofs; HR enters the verified
 * amounts. Once the proof deadline passes, months are taxed on verified amounts only, so unproven claims are recovered in the
 * final months. All amounts are paise.
 */
import { PF_WAGE_CAP, PT_AMOUNT, PT_THRESHOLD } from "./payroll";
import { AMOUNT_KEYS, EMPTY_AMOUNTS, EMPTY_DECLARATION, ageCategory, computeAnnualTax, type DeclarationAmounts, type EffectiveDeclaration, type Regime } from "./payroll-tax-in";

export const DECLARATION_STATUSES = ["declared", "proof_submitted", "verified"] as const;
export type DeclarationStatus = (typeof DECLARATION_STATUSES)[number];

export const STATUS_LABEL: Record<DeclarationStatus, string> = { declared: "Declared", proof_submitted: "Proof submitted", verified: "Verified by HR" };

/** Field metadata for the form: label, section and a hint shown under the input. */
export const AMOUNT_FIELDS: { key: keyof DeclarationAmounts; label: string; section: string; hint: string; oldOnly: boolean }[] = [
  { key: "sec80C", label: "80C investments", section: "80C", hint: "LIC, PPF, ELSS, tuition fees, home-loan principal, NSC… Your PF is added automatically. Limit ₹1,50,000 in total.", oldOnly: true },
  { key: "nps1B", label: "NPS — additional", section: "80CCD(1B)", hint: "Own NPS contribution over the 80C limit. Limit ₹50,000.", oldOnly: true },
  { key: "nps2", label: "NPS — employer contribution", section: "80CCD(2)", hint: "Allowed in both regimes: up to 10% (old) / 14% (new) of basic.", oldOnly: false },
  { key: "health80DSelf", label: "Health insurance — self, spouse, children", section: "80D", hint: "Limit ₹25,000 (₹50,000 if you or your spouse is a senior citizen); includes ₹5,000 preventive check-up.", oldOnly: true },
  { key: "health80DParents", label: "Health insurance — parents", section: "80D", hint: "Limit ₹25,000 (₹50,000 if a parent is a senior citizen). 80D total is capped at ₹1,00,000.", oldOnly: true },
  { key: "rentPaid", label: "Rent paid in the year", section: "HRA 10(13A)", hint: "Total rent for the financial year. Landlord PAN is needed when rent exceeds ₹1,00,000.", oldOnly: true },
  { key: "homeLoanInterest", label: "Home-loan interest (self-occupied)", section: "24(b)", hint: "Limit ₹2,00,000.", oldOnly: true },
  { key: "eduLoanInterest", label: "Education-loan interest", section: "80E", hint: "No upper limit; allowed for up to 8 years.", oldOnly: true },
  { key: "donations100", label: "Donations — 100% eligible", section: "80G", hint: "Eligible donations qualifying for a 100% deduction. Receipts required.", oldOnly: true },
  { key: "donations50", label: "Donations — 50% eligible", section: "80G", hint: "Donations qualifying for 50%. The 10%-of-income ceiling on some donees is not applied here.", oldOnly: true },
  { key: "lta", label: "LTA exemption claimed", section: "10(5)", hint: "Domestic travel only, two journeys in a four-year block, supported by tickets; the exemption is not available for the whole amount you spend.", oldOnly: true },
];

export type DeclarationWindow = { declareFrom: string; declareTo: string; proofFrom: string; proofTo: string };

/** Defaults: declarations open all year until 31 Dec; proofs from 1 Jan to 15 Feb (before the March payroll). */
export function defaultWindow(fy: number): DeclarationWindow {
  return { declareFrom: `${fy}-04-01`, declareTo: `${fy}-12-31`, proofFrom: `${fy + 1}-01-01`, proofTo: `${fy + 1}-02-15` };
}

export function windowState(w: DeclarationWindow, today: string) {
  return {
    declareOpen: today >= w.declareFrom && today <= w.declareTo,
    proofOpen: today >= w.proofFrom && today <= w.proofTo,
    proofClosed: today > w.proofTo,
  };
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

export function parseAmounts(json: string | null | undefined): DeclarationAmounts {
  const out = { ...EMPTY_AMOUNTS };
  if (!json) return out;
  try {
    const v = JSON.parse(json) as Record<string, unknown>;
    for (const k of AMOUNT_KEYS) out[k] = num(v?.[k]);
  } catch {
    /* corrupt JSON reads as empty */
  }
  return out;
}

export type DeclaredPayload = DeclarationAmounts & { selfSenior?: boolean; parentsSenior?: boolean; rentMetro?: boolean | null; landlordPan?: string | null };

export function parseDeclared(json: string | null | undefined): DeclaredPayload & { selfSenior: boolean; parentsSenior: boolean; rentMetro: boolean | null; landlordPan: string | null } {
  let flags: Record<string, unknown> = {};
  try {
    flags = json ? (JSON.parse(json) as Record<string, unknown>) : {};
  } catch {
    flags = {};
  }
  return {
    ...parseAmounts(json),
    selfSenior: flags.selfSenior === true,
    parentsSenior: flags.parentsSenior === true,
    rentMetro: typeof flags.rentMetro === "boolean" ? flags.rentMetro : null,
    landlordPan: typeof flags.landlordPan === "string" && flags.landlordPan ? flags.landlordPan : null,
  };
}

export type DeclarationRecord = { regime: Regime; status: DeclarationStatus; declared: string | null; verified: string | null };

/**
 * Regime and deduction amounts payroll uses for a pay period.
 * - No declaration: new regime, nothing declared.
 * - Verified: verified amounts. Otherwise declared amounts until the proof deadline, verified-so-far amounts after it.
 */
export function effectiveDeclaration(rec: DeclarationRecord | null, period: string, window: DeclarationWindow): { regime: Regime; decl: EffectiveDeclaration } {
  if (!rec) return { regime: "new", decl: EMPTY_DECLARATION };
  const declared = parseDeclared(rec.declared);
  const periodStart = `${period}-01`;
  const useVerified = rec.status === "verified" || periodStart > window.proofTo;
  const amounts = useVerified ? parseAmounts(rec.verified) : declared;
  // Employer NPS is contributed through the employer's own payroll, so it needs no employee proof.
  const decl: EffectiveDeclaration = {
    ...amounts,
    nps2: declared.nps2,
    selfSenior: declared.selfSenior,
    parentsSenior: declared.parentsSenior,
    rentMetro: declared.rentMetro,
  };
  return { regime: rec.regime, decl };
}

/** Sum of the amounts a declaration claims (for list views). */
export const totalClaimed = (a: DeclarationAmounts) => AMOUNT_KEYS.reduce((s, k) => s + a[k], 0);

/** Estimated annual tax under both regimes for an employee's CTC and declaration (full-year view, for choosing a regime). */
export function compareRegimes(a: { fy: number; annualCtc: number; pfEnrolled: boolean; metro: boolean; dob: string | null; decl: EffectiveDeclaration }) {
  const monthly = a.annualCtc / 12;
  const basic = Math.round(monthly * 0.5) * 12;
  const hra = Math.round(monthly * 0.5 * (a.metro ? 0.5 : 0.4)) * 12;
  const epf = a.pfEnrolled ? Math.round(Math.min(monthly * 0.5, PF_WAGE_CAP) * 0.12) * 12 : 0;
  const input = {
    fy: a.fy,
    age: ageCategory(a.dob, a.fy),
    grossSalary: a.annualCtc,
    basicDa: basic,
    hraReceived: hra,
    epf,
    professionalTax: monthly > PT_THRESHOLD ? PT_AMOUNT * 12 : 0,
    decl: a.decl,
    metro: a.metro,
  };
  const nw = computeAnnualTax({ ...input, regime: "new" });
  const old = computeAnnualTax({ ...input, regime: "old" });
  return { new: nw, old, better: old.totalTax < nw.totalTax ? ("old" as const) : ("new" as const) };
}
