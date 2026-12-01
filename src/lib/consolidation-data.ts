import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { canManage } from "./roles";
import { consolidate, eliminationTargets, lineKey, missingRates, type Consolidation, type Elimination, type EntityInput, type RateSet } from "./consolidation";
import { accountBalances } from "./finance";
import { YMD } from "./finance-utils";
import { addDaysYmd } from "./format";
import { isSupportedCurrency, parseRate } from "./fx";

export type EligibleOrg = { id: number; name: string; currency: string; country: string; role: string };

/**
 * Workspaces the user may consolidate: only those where they are currently an owner or admin. Every consolidation
 * request re-derives this list, so ids supplied by the client are never trusted on their own.
 */
export async function eligibleOrgs(userId: number): Promise<EligibleOrg[]> {
  const rows = await db
    .select({ id: schema.organizations.id, name: schema.organizations.name, currency: schema.organizations.currency, country: schema.organizations.country, role: schema.memberships.role })
    .from(schema.memberships)
    .innerJoin(schema.organizations, eq(schema.memberships.orgId, schema.organizations.id))
    .where(eq(schema.memberships.userId, userId))
    .orderBy(asc(schema.memberships.createdAt));
  return rows.filter((r) => canManage(r.role));
}

/** One entity's translated-ready figures: P&L period movement, balance-sheet balances at the period end, prior earnings. */
export async function loadEntity(org: EligibleOrg, from: string, to: string): Promise<EntityInput> {
  const [period, upTo, before] = await Promise.all([accountBalances(org.id, { from, to }), accountBalances(org.id, { to }), accountBalances(org.id, { to: addDaysYmd(from, -1) })]);
  const periodBy = new Map(period.map((a) => [a.id, a]));
  const accounts = upTo.map((a) => {
    const isPl = a.type === "income" || a.type === "expense";
    return { key: lineKey(a.systemKey, a.type, a.name), code: a.code, name: a.name, type: a.type, amount: isPl ? (periodBy.get(a.id)?.balance ?? 0) : a.balance };
  });
  const earn = (list: typeof before) => list.filter((a) => a.type === "income").reduce((s, a) => s + a.balance, 0) - list.filter((a) => a.type === "expense").reduce((s, a) => s + a.balance, 0);
  return { id: org.id, name: org.name, currency: org.currency, accounts, priorEarnings: earn(before) };
}

export type ConsolidationQuery = {
  orgIds: number[];
  presentation: string;
  from: string;
  to: string;
  rates: Record<string, { average: number | null; closing: number | null; historical: number | null }>;
};

type Params = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Parse the consolidation page / export query string (all values untrusted). */
export function parseConsolidationQuery(sp: Params, defaults: { presentation: string; from: string; to: string; orgIds: number[] }): ConsolidationQuery {
  const raw = sp.org === undefined ? [] : Array.isArray(sp.org) ? sp.org : [sp.org];
  const orgIds = sp.org === undefined ? defaults.orgIds : [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const cur = first(sp.cur)?.toUpperCase();
  const presentation = isSupportedCurrency(cur) ? cur : defaults.presentation;
  let from = first(sp.from) && YMD.test(first(sp.from)!) ? first(sp.from)! : defaults.from;
  let to = first(sp.to) && YMD.test(first(sp.to)!) ? first(sp.to)! : defaults.to;
  if (to < from) [from, to] = [to, from];
  const rates: ConsolidationQuery["rates"] = {};
  for (const [k, v] of Object.entries(sp)) {
    const m = /^(avg|close|hist)_([A-Z]{3})$/.exec(k);
    if (!m) continue;
    const r = parseRate(first(v));
    const slot = (rates[m[2]] ??= { average: null, closing: null, historical: null });
    if (m[1] === "avg") slot.average = r;
    else if (m[1] === "close") slot.closing = r;
    else slot.historical = r;
  }
  return { orgIds, presentation, from, to, rates };
}

export type ConsolidationView = {
  entities: EntityInput[];
  selected: EligibleOrg[];
  missing: string[];
  result: Consolidation | null;
  eliminations: (Elimination & { groupId: number })[];
  targets: ReturnType<typeof eliminationTargets>;
  groupId: number | null;
};

const sameIds = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/** The saved group (per user, workspaces and presentation currency) that owns the elimination entries, if it exists. */
export async function findGroup(userId: number, orgIds: number[], presentation: string) {
  const sorted = [...orgIds].sort((a, b) => a - b);
  const groups = await db
    .select()
    .from(schema.consolidationGroups)
    .where(and(eq(schema.consolidationGroups.userId, userId), eq(schema.consolidationGroups.presentationCurrency, presentation)));
  return groups.find((g) => sameIds((JSON.parse(g.orgIds) as number[]).slice().sort((a, b) => a - b), sorted)) ?? null;
}

export async function ensureGroup(userId: number, orgs: EligibleOrg[], presentation: string) {
  const existing = await findGroup(userId, orgs.map((o) => o.id), presentation);
  if (existing) return existing;
  const [g] = await db
    .insert(schema.consolidationGroups)
    .values({ userId, name: orgs.map((o) => o.name).join(" + ").slice(0, 120), orgIds: JSON.stringify(orgs.map((o) => o.id).sort((a, b) => a - b)), presentationCurrency: presentation })
    .returning();
  return g;
}

/** Resolve a query against the user's eligible workspaces and build the consolidated statements. */
export async function buildConsolidation(userId: number, q: ConsolidationQuery): Promise<ConsolidationView> {
  const eligible = await eligibleOrgs(userId);
  const selected = eligible.filter((o) => q.orgIds.includes(o.id));
  const entities = await Promise.all(selected.map((o) => loadEntity(o, q.from, q.to)));
  const rates: Record<string, RateSet> = {};
  for (const [cur, r] of Object.entries(q.rates)) if (r.average && r.closing) rates[cur] = { average: r.average, closing: r.closing, historical: r.historical };
  const missing = missingRates(entities, q.presentation, rates);

  const group = selected.length ? await findGroup(userId, selected.map((o) => o.id), q.presentation) : null;
  const rows = group
    ? await db
        .select()
        .from(schema.consolidationEliminations)
        .where(and(eq(schema.consolidationEliminations.groupId, group.id), eq(schema.consolidationEliminations.periodFrom, q.from), eq(schema.consolidationEliminations.periodTo, q.to)))
        .orderBy(asc(schema.consolidationEliminations.id))
    : [];
  const eliminations = rows.map((r) => ({ id: r.id, groupId: r.groupId, memo: r.memo, lines: JSON.parse(r.lines) as Elimination["lines"] }));
  const result = selected.length && missing.length === 0 ? consolidate(entities, rates, q.presentation, eliminations) : null;
  return { entities, selected, missing, result, eliminations, targets: eliminationTargets(entities), groupId: group?.id ?? null };
}

/** Delete an elimination entry the user owns (through its group). */
export async function deleteElimination(userId: number, id: number) {
  const [row] = await db
    .select({ id: schema.consolidationEliminations.id })
    .from(schema.consolidationEliminations)
    .innerJoin(schema.consolidationGroups, eq(schema.consolidationEliminations.groupId, schema.consolidationGroups.id))
    .where(and(eq(schema.consolidationEliminations.id, id), eq(schema.consolidationGroups.userId, userId)))
    .limit(1);
  if (!row) return false;
  await db.delete(schema.consolidationEliminations).where(eq(schema.consolidationEliminations.id, id));
  return true;
}

