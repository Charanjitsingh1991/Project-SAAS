import "server-only";
import { and, eq, gte, inArray, lt, ne, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Role } from "@/db/schema";
import { sendEmail } from "./email";
import { orgEntitlements } from "./entitlements";
import { formatMoney, formatMoneyCompact } from "./money";
import { computeInsights, type Insight } from "./insights";
import { isDigestDue, localYmd, parseReportModules, periodDaysFor, periodLabelFor, type ReportFrequency } from "./report-schedule";
import { ALL_MODULES } from "./plans";
import { roleCanUse, type ModuleKey } from "./roles";

/*
 * Emailed KPI digests. Content is computed per recipient: only modules their role can open and the
 * workspace's plan includes, so a digest never carries numbers the person couldn't see in the app.
 */

type Org = typeof schema.organizations.$inferSelect;

export type DigestSection = { module: ModuleKey; title: string; href: string; kpis: { label: string; value: string }[] };

export const MODULE_TITLES: Record<ModuleKey, string> = {
  hrm: "People",
  payroll: "Payroll",
  crm: "Sales",
  finance: "Finance",
  inventory: "Inventory",
  projects: "Projects",
  helpdesk: "Support",
  analytics: "Analytics",
};

const HREF: Record<ModuleKey, string> = { hrm: "/app/hrm", payroll: "/app/payroll", crm: "/app/crm", finance: "/app/finance", inventory: "/app/inventory", projects: "/app/projects", helpdesk: "/app/helpdesk", analytics: "/app/analytics" };

/** Modules this role may receive in a digest for this workspace (analytics has no KPIs of its own: it carries insights). */
export function digestModules(org: Org, role: Role): ModuleKey[] {
  const plan = orgEntitlements(org).modules;
  return ALL_MODULES.filter((m) => m !== "analytics" && plan.includes(m) && roleCanUse(role, m));
}

const n = (v: unknown) => Number(v ?? 0);
const count = (v: number) => v.toLocaleString("en-IN");

async function sectionFor(m: ModuleKey, org: Org, since: Date, now: Date): Promise<DigestSection | null> {
  const orgId = org.id;
  const cur = org.currency;
  const sinceYmd = localYmd(since, org.timezone);
  const today = localYmd(now, org.timezone);
  const kpis: DigestSection["kpis"] = [];

  if (m === "crm") {
    const D = schema.deals;
    const [open] = await db
      .select({ c: sql<number>`count(*)`, v: sql<number>`coalesce(sum(${D.value}), 0)`, w: sql<number>`coalesce(sum(${D.value} * ${D.probability} / 100), 0)` })
      .from(D)
      .where(and(eq(D.orgId, orgId), inArray(D.stage, ["lead", "qualified", "proposal", "negotiation"])));
    const [won] = await db
      .select({ c: sql<number>`count(*)`, v: sql<number>`coalesce(sum(${D.value}), 0)` })
      .from(D)
      .where(and(eq(D.orgId, orgId), eq(D.stage, "won"), gte(D.closedAt, since)));
    const newDeals = await db.$count(D, and(eq(D.orgId, orgId), gte(D.createdAt, since)));
    const overdue = await db.$count(schema.crmActivities, and(eq(schema.crmActivities.orgId, orgId), eq(schema.crmActivities.done, false), lt(schema.crmActivities.dueDate, today)));
    kpis.push(
      { label: "Open pipeline", value: `${formatMoneyCompact(n(open.v), cur)} across ${count(n(open.c))} deals` },
      { label: "Weighted forecast", value: formatMoneyCompact(n(open.w), cur) },
      { label: "New deals", value: count(newDeals) },
      { label: "Deals won", value: `${count(n(won.c))} (${formatMoneyCompact(n(won.v), cur)})` },
      { label: "Overdue follow-ups", value: count(overdue) },
    );
  }

  if (m === "finance") {
    const I = schema.invoices;
    const [ar] = await db
      .select({ c: sql<number>`count(*)`, v: sql<number>`coalesce(sum(${I.total} - ${I.amountPaid}), 0)` })
      .from(I)
      .where(and(eq(I.orgId, orgId), inArray(I.status, ["sent", "partial"])));
    const overdue = await db.$count(I, and(eq(I.orgId, orgId), inArray(I.status, ["sent", "partial"]), lt(I.dueDate, today)));
    const [issued] = await db
      .select({ c: sql<number>`count(*)`, v: sql<number>`coalesce(sum(${I.total}), 0)` })
      .from(I)
      .where(and(eq(I.orgId, orgId), ne(I.status, "draft"), ne(I.status, "void"), gte(I.issueDate, sinceYmd)));
    const [paid] = await db
      .select({ v: sql<number>`coalesce(sum(${I.amountPaid}), 0)` })
      .from(I)
      .where(and(eq(I.orgId, orgId), eq(I.status, "paid"), gte(I.issueDate, sinceYmd)));
    kpis.push(
      { label: "Receivables outstanding", value: `${formatMoney(n(ar.v), cur)} on ${count(n(ar.c))} invoices` },
      { label: "Overdue invoices", value: count(overdue) },
      { label: "Invoiced in period", value: `${formatMoney(n(issued.v), cur)} (${count(n(issued.c))})` },
      { label: "Paid in full (issued in period)", value: formatMoney(n(paid.v), cur) },
    );
  }

  if (m === "hrm") {
    const E = schema.employees;
    const heads = await db.$count(E, and(eq(E.orgId, orgId), eq(E.status, "active")));
    const joiners = await db.$count(E, and(eq(E.orgId, orgId), gte(E.joinDate, sinceYmd)));
    const pending = await db.$count(schema.leaveRequests, and(eq(schema.leaveRequests.orgId, orgId), eq(schema.leaveRequests.status, "pending")));
    kpis.push({ label: "Active headcount", value: count(heads) }, { label: "Joiners in period", value: count(joiners) }, { label: "Leave requests awaiting approval", value: count(pending) });
  }

  if (m === "payroll") {
    const R = schema.payrollRuns;
    const [run] = await db.select().from(R).where(and(eq(R.orgId, orgId), ne(R.status, "draft"))).orderBy(sql`${R.period} desc`).limit(1);
    if (run) {
      kpis.push({ label: `Latest run (${run.period})`, value: `${formatMoney(run.totalNet, cur)} net for ${count(run.employeeCount)} people`, }, { label: "Employer cost", value: formatMoney(run.totalEmployerCost, cur) }, { label: "Status", value: run.status });
    } else kpis.push({ label: "Payroll", value: "No approved run yet" });
  }

  if (m === "inventory") {
    const [stock] = await db
      .select({ v: sql<number>`coalesce(sum(${schema.stockLevels.quantity} * ${schema.products.costPrice}), 0)` })
      .from(schema.stockLevels)
      .innerJoin(schema.products, eq(schema.stockLevels.productId, schema.products.id))
      .where(eq(schema.stockLevels.orgId, orgId));
    const products = await db.$count(schema.products, and(eq(schema.products.orgId, orgId), eq(schema.products.active, true)));
    kpis.push({ label: "Stock value (at cost)", value: formatMoneyCompact(n(stock.v), cur) }, { label: "Active products", value: count(products) });
  }

  if (m === "projects") {
    const active = await db.$count(schema.projects, and(eq(schema.projects.orgId, orgId), eq(schema.projects.status, "active")));
    const [time] = await db
      .select({ total: sql<number>`coalesce(sum(${schema.timeEntries.hours}), 0)`, billable: sql<number>`coalesce(sum(case when ${schema.timeEntries.billable} then ${schema.timeEntries.hours} else 0 end), 0)` })
      .from(schema.timeEntries)
      .where(and(eq(schema.timeEntries.orgId, orgId), gte(schema.timeEntries.date, sinceYmd)));
    const total = n(time.total);
    kpis.push({ label: "Active projects", value: count(active) }, { label: "Hours logged", value: `${total.toFixed(1)} h (${total ? Math.round((n(time.billable) / total) * 100) : 0}% billable)` });
  }

  if (m === "helpdesk") {
    const T = schema.tickets;
    const open = await db.$count(T, and(eq(T.orgId, orgId), inArray(T.status, ["open", "pending", "on_hold"])));
    const created = await db.$count(T, and(eq(T.orgId, orgId), gte(T.createdAt, since)));
    const resolved = await db.$count(T, and(eq(T.orgId, orgId), gte(T.resolvedAt, since)));
    const breached = await db.$count(T, and(eq(T.orgId, orgId), inArray(T.status, ["open", "pending", "on_hold"]), lt(T.resolutionDueAt, now)));
    const [csat] = await db
      .select({ a: sql<number | null>`avg(${T.csatRating})`, c: sql<number>`count(${T.csatRating})` })
      .from(T)
      .where(and(eq(T.orgId, orgId), gte(T.updatedAt, since)));
    kpis.push(
      { label: "Open tickets", value: count(open) },
      { label: "New tickets", value: count(created) },
      { label: "Resolved", value: count(resolved) },
      { label: "SLA breached right now", value: count(breached) },
      { label: "CSAT", value: n(csat.c) ? `${n(csat.a).toFixed(1)} / 5 (${count(n(csat.c))} ratings)` : "No ratings" },
    );
  }

  return kpis.length ? { module: m, title: MODULE_TITLES[m], href: HREF[m], kpis } : null;
}

export type Digest = { sections: DigestSection[]; insights: Insight[] };

export async function buildDigest(org: Org, role: Role, wanted: ModuleKey[], days: number, now = new Date()): Promise<Digest> {
  const allowed = digestModules(org, role);
  const modules = wanted.length ? allowed.filter((m) => wanted.includes(m)) : allowed;
  const since = new Date(now.getTime() - days * 86_400_000);
  const sections: DigestSection[] = [];
  for (const m of modules) {
    const s = await sectionFor(m, org, since, now);
    if (s) sections.push(s);
  }
  const insights = modules.length ? (await computeInsights({ org, role }, 30)).filter((i) => modules.includes(i.module)).slice(0, 6) : [];
  return { sections, insights };
}

/** Public origin for links in emails sent outside a request (cron). */
const baseUrl = () => (process.env.APP_URL || "https://saasmodels.tech").replace(/\/$/, "");

export function digestParagraphs(org: Org, d: Digest, frequency: ReportFrequency) {
  const base = baseUrl();
  const out = [`Here is your ${frequency} summary for ${org.name}, covering ${periodLabelFor(frequency)}.`];
  if (!d.sections.length) out.push("There are no modules to report on for your role and plan.");
  for (const s of d.sections) out.push(`${s.title.toUpperCase()}\n${s.kpis.map((k) => `• ${k.label}: ${k.value}`).join("\n")}\nOpen: ${base}${s.href}`);
  if (d.insights.length) out.push(`NEEDS ATTENTION\n${d.insights.map((i) => `• ${i.title}: ${i.detail}`).join("\n")}`);
  else if (d.sections.length) out.push("NEEDS ATTENTION\nAll clear: no stuck deals, overdue invoices, stock-outs or SLA breaches.");
  return out;
}

/** Build and send one subscriber's digest. `test` marks a manual "send me a test". */
export async function sendDigest(org: Org, user: { email: string }, role: Role, sub: { frequency: ReportFrequency; modules: string }, test = false) {
  const digest = await buildDigest(org, role, parseReportModules(sub.modules), periodDaysFor(sub.frequency));
  return sendEmail({
    to: user.email,
    subject: `${test ? "[Test] " : ""}${org.name}: your ${sub.frequency} report`,
    paragraphs: [...digestParagraphs(org, digest, sub.frequency), `Manage this report: ${baseUrl()}/app/analytics/reports`],
    action: { label: "Open analytics", url: `${baseUrl()}/app/analytics` },
  });
}

/**
 * Sends every digest that is due. Runs inside the daily cron: skips locked workspaces, plans without any
 * reportable module, and members who left; one failure never stops the rest.
 */
export async function sendDueDigests(now = new Date()) {
  const rows = await db
    .select({ sub: schema.reportSubscriptions, org: schema.organizations, user: schema.users, role: schema.memberships.role })
    .from(schema.reportSubscriptions)
    .innerJoin(schema.organizations, eq(schema.reportSubscriptions.orgId, schema.organizations.id))
    .innerJoin(schema.users, eq(schema.reportSubscriptions.userId, schema.users.id))
    .innerJoin(schema.memberships, and(eq(schema.memberships.orgId, schema.reportSubscriptions.orgId), eq(schema.memberships.userId, schema.reportSubscriptions.userId)))
    .where(eq(schema.reportSubscriptions.active, true));

  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const r of rows) {
    if (!isDigestDue(r.sub, now, r.org.timezone)) continue;
    if (orgEntitlements(r.org).locked || !digestModules(r.org, r.role).length) {
      skipped++;
      continue;
    }
    try {
      const res = await sendDigest(r.org, r.user, r.role, r.sub);
      await db
        .update(schema.reportSubscriptions)
        .set(res.sent ? { lastSentAt: now, lastError: null } : { lastError: res.error ?? "Email not delivered." })
        .where(eq(schema.reportSubscriptions.id, r.sub.id));
      if (res.sent) sent++;
      else failed++;
    } catch (e) {
      console.error("digest failed", r.sub.id, e);
      failed++;
    }
  }
  return { sent, failed, skipped };
}

