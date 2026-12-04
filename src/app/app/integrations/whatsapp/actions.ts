"use server";

import { eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { z } from "zod";
import { db, schema } from "@/db";
import { ctxOf, logActivity } from "@/lib/activity";
import type { FormState } from "@/lib/definitions";
import { formObject } from "@/lib/format";
import { requireWorkspace } from "@/lib/tenancy";
import { checkCredentials, connectionForOrg, encodeConfig, hashVerifyToken, newVerifyToken } from "@/lib/whatsapp";

const Schema = z.object({
  phoneNumberId: z.string().trim().regex(/^\d{5,30}$/, "The phone number ID is the long number from WhatsApp → API Setup in your Meta app."),
  accessToken: z.string().trim().min(20, "Paste the access token.").max(1000),
  appSecret: z.string().trim().regex(/^[A-Za-z0-9]{16,64}$/, "The app secret is on Meta app → Settings → Basic."),
});

export async function connectWhatsAppAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ manage: true, module: "helpdesk" });
  const p = Schema.safeParse(formObject(fd));
  if (!p.success) return { errors: z.flattenError(p.error).fieldErrors, message: "Please fix the highlighted fields." };
  const orgId = ws.org.id;

  const [taken] = await db.select({ orgId: schema.whatsappConnections.orgId }).from(schema.whatsappConnections).where(eq(schema.whatsappConnections.phoneNumberId, p.data.phoneNumberId)).limit(1);
  if (taken && taken.orgId !== orgId) return { errors: { phoneNumberId: ["That number is already connected to another workspace."] }, message: "That number is already connected to another workspace." };

  const check = await checkCredentials(p.data.phoneNumberId, p.data.accessToken);
  if (!check.ok) return { errors: { accessToken: [check.error] }, message: check.error };

  const existing = await connectionForOrg(orgId);
  const verifyToken = existing?.config?.verifyToken ?? newVerifyToken();
  const row = {
    phoneNumberId: p.data.phoneNumberId,
    displayPhone: check.displayPhone,
    configEnc: encodeConfig({ accessToken: p.data.accessToken, appSecret: p.data.appSecret, verifyToken }),
    verifyTokenHash: hashVerifyToken(verifyToken),
    active: true,
    updatedAt: new Date(),
  };
  await db
    .insert(schema.whatsappConnections)
    .values({ orgId, ...row })
    .onConflictDoUpdate({ target: schema.whatsappConnections.orgId, set: row });
  await logActivity(ctxOf(ws), { module: "helpdesk", entityType: "integration", action: "connected", summary: `Connected WhatsApp${check.displayPhone ? ` (${check.displayPhone})` : ""}` });
  refresh();
  return { ok: true, message: "WhatsApp connected. Now add the webhook in your Meta app (see the steps on the right)." };
}

export async function regenerateWhatsAppVerifyTokenAction(): Promise<FormState> {
  const ws = await requireWorkspace({ manage: true, module: "helpdesk" });
  const conn = await connectionForOrg(ws.org.id);
  if (!conn?.config) return { message: "Connect WhatsApp first." };
  const verifyToken = newVerifyToken();
  await db
    .update(schema.whatsappConnections)
    .set({ configEnc: encodeConfig({ ...conn.config, verifyToken }), verifyTokenHash: hashVerifyToken(verifyToken), updatedAt: new Date() })
    .where(eq(schema.whatsappConnections.orgId, ws.org.id));
  await logActivity(ctxOf(ws), { module: "helpdesk", entityType: "integration", action: "updated", summary: "Regenerated the WhatsApp verify token" });
  refresh();
  return { ok: true, message: "New verify token generated. Update it in your Meta webhook settings." };
}

export async function disconnectWhatsAppAction(): Promise<FormState> {
  const ws = await requireWorkspace({ manage: true, module: "helpdesk" });
  await db.delete(schema.whatsappConnections).where(eq(schema.whatsappConnections.orgId, ws.org.id));
  await logActivity(ctxOf(ws), { module: "helpdesk", entityType: "integration", action: "disconnected", summary: "Disconnected WhatsApp" });
  refresh();
  return { ok: true, message: "WhatsApp disconnected." };
}
