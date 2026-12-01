import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { decryptSecret, encryptSecret } from "./crypto";
import { whatsappSendError } from "./inbound";

/*
 * WhatsApp Business (Meta Cloud API) per workspace. Credentials live encrypted in whatsapp_connections;
 * the phone number id is stored in clear (unique) so inbound webhooks can be routed to the workspace.
 */

/** Graph API version; override with WHATSAPP_GRAPH_VERSION when Meta retires this one. */
export const graphVersion = () => process.env.WHATSAPP_GRAPH_VERSION?.trim() || "v25.0";

export type WhatsAppConfig = { accessToken: string; appSecret: string; verifyToken: string };

export const hashVerifyToken = (token: string) => createHash("sha256").update(token).digest("hex");
export const newVerifyToken = () => randomBytes(18).toString("hex");

export const encodeConfig = (c: WhatsAppConfig) => encryptSecret(JSON.stringify(c));

export function decodeConfig(enc: string): WhatsAppConfig | null {
  const raw = decryptSecret(enc);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<WhatsAppConfig>;
    return v.accessToken && v.appSecret && v.verifyToken ? (v as WhatsAppConfig) : null;
  } catch {
    return null;
  }
}

type Connection = typeof schema.whatsappConnections.$inferSelect;

export async function connectionForOrg(orgId: number): Promise<(Connection & { config: WhatsAppConfig | null }) | null> {
  const [row] = await db.select().from(schema.whatsappConnections).where(eq(schema.whatsappConnections.orgId, orgId)).limit(1);
  return row ? { ...row, config: decodeConfig(row.configEnc) } : null;
}

export async function connectionForPhoneNumberId(phoneNumberId: string) {
  const [row] = await db
    .select()
    .from(schema.whatsappConnections)
    .where(and(eq(schema.whatsappConnections.phoneNumberId, phoneNumberId), eq(schema.whatsappConnections.active, true)))
    .limit(1);
  return row ? { ...row, config: decodeConfig(row.configEnc) } : null;
}

type GraphError = { error?: { message?: string; code?: number } };

/** Confirms the phone number id and token work; returns the business number to display. */
export async function checkCredentials(phoneNumberId: string, accessToken: string): Promise<{ ok: true; displayPhone: string | null } | { ok: false; error: string }> {
  try {
    const res = await fetch(`https://graph.facebook.com/${graphVersion()}/${encodeURIComponent(phoneNumberId)}?fields=display_phone_number,verified_name`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(8000),
    });
    const json = (await res.json().catch(() => ({}))) as GraphError & { display_phone_number?: string };
    if (!res.ok) return { ok: false, error: json.error?.code === 190 ? "Meta rejected the access token. Generate a permanent system-user token." : `Meta could not find that phone number: ${json.error?.message ?? res.status}` };
    return { ok: true, displayPhone: json.display_phone_number ?? null };
  } catch {
    return { ok: false, error: "Could not reach Meta to check the credentials. Try again." };
  }
}

export type SendResult = { ok: true; messageId: string | null } | { ok: false; message: string };

/** Sends a free-form text message. The caller must have checked the 24-hour window. */
export async function sendWhatsAppText(orgId: number, toPhone: string, body: string): Promise<SendResult> {
  const conn = await connectionForOrg(orgId);
  if (!conn?.active || !conn.config) return { ok: false, message: "WhatsApp is not connected for this workspace. Connect it under Integrations." };
  try {
    const res = await fetch(`https://graph.facebook.com/${graphVersion()}/${encodeURIComponent(conn.phoneNumberId)}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${conn.config.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: toPhone.replace(/\D/g, ""), type: "text", text: { preview_url: false, body: body.slice(0, 4096) } }),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => ({}))) as GraphError & { messages?: { id?: string }[] };
    if (!res.ok) return { ok: false, message: whatsappSendError(json.error?.code ?? null, json.error?.message ?? null) };
    return { ok: true, messageId: json.messages?.[0]?.id ?? null };
  } catch {
    return { ok: false, message: "Could not reach WhatsApp. Try again in a moment." };
  }
}
