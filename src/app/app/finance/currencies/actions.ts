"use server";

import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { z } from "zod";
import { db, schema } from "@/db";
import { ctxOf, logActivity } from "@/lib/activity";
import type { FormState } from "@/lib/definitions";
import { YMD } from "@/lib/finance-utils";
import { formatMoney, formObject, todayYmd } from "@/lib/format";
import { isSupportedCurrency, parseRate } from "@/lib/fx";
import { postRevaluation, recordRate, undoRevaluation } from "@/lib/fx-data";
import { requireWorkspace } from "@/lib/tenancy";

const FIX = "Please fix the highlighted fields.";
const date = z.string().regex(YMD, "Pick a date.");

/** Record a rate by hand so the next document in that currency is pre-filled with it. */
export async function addRateAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "finance" });
  const p = z.object({ currency: z.string().trim().toUpperCase(), rate: z.string(), date }).safeParse(formObject(fd));
  if (!p.success) return { errors: z.flattenError(p.error).fieldErrors, message: FIX };
  if (!isSupportedCurrency(p.data.currency) || p.data.currency === ws.org.currency) return { errors: { currency: ["Choose a foreign currency."] }, message: FIX };
  const rate = parseRate(p.data.rate);
  if (!rate) return { errors: { rate: ["Enter a positive rate."] }, message: FIX };
  await recordRate(ws.org.id, p.data.currency, rate, p.data.date, "manual");
  refresh();
  return { ok: true, message: `Rate saved: 1 ${p.data.currency} = ${rate} ${ws.org.currency}.` };
}

/** Pre-select a currency on a customer's invoices or a vendor's bills. */
export async function setDefaultCurrencyAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "finance" });
  const p = z.object({ kind: z.enum(["company", "vendor"]), id: z.coerce.number().int().positive(), currency: z.string().trim().toUpperCase() }).safeParse(formObject(fd));
  if (!p.success) return { message: "Invalid request." };
  if (p.data.currency && !isSupportedCurrency(p.data.currency)) return { message: "Unsupported currency." };
  const value = !p.data.currency || p.data.currency === ws.org.currency ? null : p.data.currency;
  const res =
    p.data.kind === "company"
      ? await db.update(schema.companies).set({ defaultCurrency: value }).where(and(eq(schema.companies.id, p.data.id), eq(schema.companies.orgId, ws.org.id))).returning({ id: schema.companies.id })
      : await db.update(schema.vendors).set({ defaultCurrency: value }).where(and(eq(schema.vendors.id, p.data.id), eq(schema.vendors.orgId, ws.org.id))).returning({ id: schema.vendors.id });
  if (!res.length) return { message: "Not found." };
  refresh();
  return { ok: true, message: value ? `Default currency set to ${value}.` : "Default currency cleared." };
}

/** Post a period-end revaluation of open foreign receivables/payables at the entered rates (auto-reverses the next day). */
export async function postRevaluationAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "finance" });
  const raw = formObject(fd);
  const p = z.object({ date }).safeParse(raw);
  if (!p.success) return { errors: z.flattenError(p.error).fieldErrors, message: FIX };
  if (p.data.date > todayYmd()) return { errors: { date: ["Revalue as at today or an earlier date."] }, message: FIX };
  const rates: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    const m = /^rate_([A-Z]{3})$/.exec(k);
    if (!m || typeof v !== "string" || !v.trim()) continue;
    const r = parseRate(v);
    if (!r) return { message: `Enter a valid rate for ${m[1]}.` };
    if (!isSupportedCurrency(m[1]) || m[1] === ws.org.currency) return { message: `${m[1]} can't be revalued.` };
    rates[m[1]] = r;
  }
  if (!Object.keys(rates).length) return { message: "Enter at least one closing rate." };
  const ctx = ctxOf(ws);
  const res = await postRevaluation(ctx, ws.org.currency, p.data.date, rates);
  if ("error" in res) return { message: res.error };
  await logActivity(ctx, {
    module: "finance",
    entityType: "fx_revaluation",
    entityId: res.id,
    action: "posted",
    summary: `Posted FX revaluation at ${p.data.date}: ${res.netGainLoss >= 0 ? "gain" : "loss"} ${formatMoney(Math.abs(res.netGainLoss), ws.org.currency)}`,
  });
  refresh();
  return { ok: true, message: `Revaluation posted: unrealized ${res.netGainLoss >= 0 ? "gain" : "loss"} ${formatMoney(Math.abs(res.netGainLoss), ws.org.currency)}. It reverses automatically on the next day.` };
}

export async function undoRevaluationAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "finance" });
  const p = z.object({ id: z.coerce.number().int().positive() }).safeParse(formObject(fd));
  if (!p.success) return { message: "Invalid revaluation." };
  const err = await undoRevaluation(ctxOf(ws), p.data.id);
  if (err) return { message: err };
  refresh();
  return { ok: true, message: "Revaluation undone." };
}
