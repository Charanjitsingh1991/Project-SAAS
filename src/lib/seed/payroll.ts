import "server-only";
import { and, desc, eq, gt, ne } from "drizzle-orm";
import { db, schema } from "@/db";
import { addDaysYmd, todayYmd } from "@/lib/format";
import type { Ctx } from "@/lib/activity";
import { approvePayrollRun, createPayrollRun, payPayrollRun } from "@/lib/payroll-data";
import { fyOfPeriod } from "@/lib/payroll-tax-in";
import { nextNumber } from "@/lib/sequence";

function lastWorkingDay(period: string) {
  const [y, m] = period.split("-").map(Number);
  let d = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  while ([0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay())) d = addDaysYmd(d, -1);
  return d;
}

const R = 100;

/** ISO 13616 IBAN for the UAE: AEkk + 3-digit bank code + 16-digit account number. */
function uaeIban(bankCode: string, account: string) {
  const bban = `${bankCode}${account.padStart(16, "0")}`;
  const digits = `${bban}AE00`.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let rem = 0;
  for (const d of digits) rem = (rem * 10 + Number(d)) % 97;
  return `AE${String(98 - rem).padStart(2, "0")}${bban}`;
}

/** India: a mix of regimes with declarations at every stage, for the current financial year (and the previous month's if it differs). */
async function seedIndiaDeclarations(ctx: Ctx, fys: number[]) {
  const emps = await db
    .select({ id: schema.employees.id })
    .from(schema.employees)
    .where(and(eq(schema.employees.orgId, ctx.orgId), ne(schema.employees.status, "exited"), gt(schema.employees.annualCtc, 0)))
    .orderBy(desc(schema.employees.annualCtc));
  // Skip the highest paid (founder: new regime by default); the next four show each state.
  const [a, b, c, d] = emps.slice(1, 5);
  const amounts = (o: Record<string, number | boolean | string | null>) => JSON.stringify(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "number" ? v * R : v])));
  const rows: (typeof schema.taxDeclarations.$inferInsert)[] = [];
  for (const fy of fys) {
    const base = { orgId: ctx.orgId, fy };
    if (a) {
      const decl = { sec80C: 1_50_000, nps1B: 50_000, health80DSelf: 25_000, health80DParents: 30_000, parentsSenior: true, rentPaid: 3_60_000, rentMetro: null, landlordPan: "AAAPL1234C" };
      rows.push({ ...base, employeeId: a.id, regime: "old", status: "verified", declared: amounts(decl), verified: amounts({ ...decl, health80DParents: 25_000 }), proofNote: "Rent receipts (12), LIC and PPF statements, health-insurance receipts.", hrNote: "Parents' premium verified at ₹25,000.", verifiedAt: new Date(), verifiedBy: ctx.userId });
    }
    if (b) {
      rows.push({
        ...base,
        employeeId: b.id,
        regime: "old",
        status: "proof_submitted",
        declared: amounts({ sec80C: 1_20_000, health80DSelf: 18_000, rentPaid: 2_40_000, eduLoanInterest: 40_000, rentMetro: null }),
        proofNote: "Rent receipts, ELSS statement and education-loan interest certificate uploaded to the HR drive.",
        proofSubmittedAt: new Date(),
      });
    }
    if (c) rows.push({ ...base, employeeId: c.id, regime: "old", status: "declared", declared: amounts({ sec80C: 1_50_000, homeLoanInterest: 2_00_000, donations100: 10_000 }) });
    if (d) rows.push({ ...base, employeeId: d.id, regime: "new", status: "declared", declared: amounts({ nps2: 60_000 }) });
  }
  if (rows.length) await db.insert(schema.taxDeclarations).values(rows);
}

/** UAE: an Abu Dhabi national on ADPF and a Saudi national on the GCC extension (the other national stays on GPSSA). */
async function seedUaePensions(ctx: Ctx) {
  const [org] = await db.select({ state: schema.organizations.state }).from(schema.organizations).where(eq(schema.organizations.id, ctx.orgId)).limit(1);
  const nationals = await db
    .select({ id: schema.employees.id, workLocation: schema.employees.workLocation })
    .from(schema.employees)
    .where(and(eq(schema.employees.orgId, ctx.orgId), eq(schema.employees.nationality, "AE")));
  const abuDhabi = nationals.find((e) => /abu\s*dhabi/i.test(e.workLocation ?? org?.state ?? ""));
  if (abuDhabi) await db.update(schema.employees).set({ pensionScheme: "adpf" }).where(eq(schema.employees.id, abuDhabi.id));

  const [dept] = await db.select({ id: schema.departments.id }).from(schema.departments).where(and(eq(schema.departments.orgId, ctx.orgId), eq(schema.departments.name, "Sales"))).limit(1);
  const code = await nextNumber(ctx.orgId, "employee");
  const monthly = 22_000;
  await db.insert(schema.employees).values({
    orgId: ctx.orgId,
    code,
    name: "Khalid Al Otaibi",
    email: "khalid@acme-demo.ae",
    gender: "male",
    dob: "1988-05-17",
    address: "Dubai, United Arab Emirates",
    departmentId: dept?.id ?? null,
    designation: "Key Account Manager",
    workLocation: "Dubai",
    joinDate: addDaysYmd(todayYmd(), -400),
    annualCtc: monthly * 12 * R,
    salaryComponents: JSON.stringify({ basic: 13_200 * R, housing: 5_500 * R, transport: 2_200 * R, other: 1_100 * R }),
    pfEnrolled: false,
    metro: false,
    nationality: "SA",
    emiratesId: "784-1988-4521873-4",
    wpsPersonId: "10012345678901",
    iban: uaeIban("026", "1001234567890123"),
    bankName: "Emirates NBD",
    bankRoutingCode: "302620122",
    pensionScheme: "gcc_sa",
  });
}

/** Previous month: fully processed (created → approved → paid). Current month: draft. */
export async function seedPayroll(ctx: Ctx): Promise<void> {
  const current = todayYmd().slice(0, 7);
  const [y, m] = current.split("-").map(Number);
  const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;

  const [org] = await db.select({ country: schema.organizations.country }).from(schema.organizations).where(eq(schema.organizations.id, ctx.orgId)).limit(1);
  if (org?.country === "AE") await seedUaePensions(ctx);
  else await seedIndiaDeclarations(ctx, [...new Set([fyOfPeriod(prev), fyOfPeriod(current)])]);

  const past = await createPayrollRun(ctx, prev);
  if ("runId" in past) {
    await approvePayrollRun(ctx, past.runId);
    await payPayrollRun(ctx, past.runId, lastWorkingDay(prev));
  }
  await createPayrollRun(ctx, current);
}
