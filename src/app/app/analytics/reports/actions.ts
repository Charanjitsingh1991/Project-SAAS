"use server";

import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { z } from "zod";
import { db, schema } from "@/db";
import { REPORT_FREQUENCIES } from "@/db/schema";
import { ctxOf, logActivity } from "@/lib/activity";
import type { FormState } from "@/lib/definitions";
import { digestModules, sendDigest } from "@/lib/digest";
import { parseReportModules } from "@/lib/report-schedule";
import { requireWorkspace } from "@/lib/tenancy";

const Schema = z.object({
  frequency: z.enum(REPORT_FREQUENCIES),
  weekday: z.coerce.number().int().min(0).max(6),
  dayOfMonth: z.coerce.number().int().min(1, "Pick a day from 1 to 28.").max(28, "Pick a day from 1 to 28."),
});

export async function saveReportAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace();
  const p = Schema.safeParse(Object.fromEntries([...fd.entries()].map(([k, v]) => [k, String(v)])));
  if (!p.success) return { errors: z.flattenError(p.error).fieldErrors, message: "Please fix the highlighted fields." };
  const allowed = digestModules(ws.org, ws.role);
  const modules = allowed.filter((m) => fd.getAll("modules").includes(m));
  const active = fd.get("active") === "on";
  if (active && !modules.length) return { message: "Pick at least one module to include." };

  const values = { frequency: p.data.frequency, weekday: p.data.weekday, dayOfMonth: p.data.dayOfMonth, modules: JSON.stringify(modules), active };
  await db
    .insert(schema.reportSubscriptions)
    .values({ orgId: ws.org.id, userId: ws.user.id, ...values })
    .onConflictDoUpdate({ target: [schema.reportSubscriptions.orgId, schema.reportSubscriptions.userId], set: values });
  await logActivity(ctxOf(ws), { module: "workspace", entityType: "report_subscription", action: active ? "subscribed" : "paused", summary: active ? `Subscribed to a ${p.data.frequency} email report` : "Paused the scheduled email report" });
  refresh();
  return { ok: true, message: active ? "Saved. Your first report arrives at the next scheduled time." : "Saved. Reports are paused." };
}

export async function sendTestReportAction(): Promise<FormState> {
  const ws = await requireWorkspace();
  const [sub] = await db
    .select()
    .from(schema.reportSubscriptions)
    .where(and(eq(schema.reportSubscriptions.orgId, ws.org.id), eq(schema.reportSubscriptions.userId, ws.user.id)))
    .limit(1);
  const picked = parseReportModules(sub?.modules);
  const res = await sendDigest(ws.org, ws.user, ws.role, { frequency: sub?.frequency ?? "weekly", modules: JSON.stringify(picked) }, true);
  if (!res.sent) return { message: `The test email could not be sent: ${res.error ?? "email is not configured."}` };
  return { ok: true, message: `Test report sent to ${ws.user.email}.` };
}
