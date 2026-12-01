import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { helpdeskOrgById, ingestInbound } from "@/lib/helpdesk-inbound";
import { parseWhatsAppPayload, verifyMetaSignature, waPhone } from "@/lib/inbound";
import { connectionForPhoneNumberId, hashVerifyToken } from "@/lib/whatsapp";

/*
 * WhatsApp Cloud API webhook (one URL for every workspace).
 * GET  — Meta's verification handshake: echoes hub.challenge when hub.verify_token matches a workspace's token.
 * POST — signed (X-Hub-Signature-256, keyed by that workspace's app secret) message and status events, routed by
 *        metadata.phone_number_id. Unsigned or wrongly signed events are rejected and never create tickets.
 */

const MAX_BODY = 1_000_000;

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const token = q.get("hub.verify_token");
  const challenge = q.get("hub.challenge");
  if (q.get("hub.mode") !== "subscribe" || !token || !challenge || token.length > 200) return new Response("Forbidden", { status: 403 });
  const [row] = await db.select({ id: schema.whatsappConnections.id }).from(schema.whatsappConnections).where(eq(schema.whatsappConnections.verifyTokenHash, hashVerifyToken(token))).limit(1);
  if (!row) return new Response("Forbidden", { status: 403 });
  return new Response(challenge.slice(0, 200), { headers: { "Content-Type": "text/plain" } });
}

const RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };

export async function POST(req: Request) {
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return new Response("Payload too large", { status: 413 });
  const raw = await req.text();
  if (raw.length > MAX_BODY) return new Response("Payload too large", { status: 413 });
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  const { messages, statuses } = parseWhatsAppPayload(payload);
  const phoneIds = [...new Set([...messages.map((m) => m.phoneNumberId), ...statuses.map((s) => s.phoneNumberId)])];
  if (!phoneIds.length) return new Response("OK");

  const signature = req.headers.get("x-hub-signature-256");
  let rejected = 0;
  try {
    for (const phoneNumberId of phoneIds) {
      const conn = await connectionForPhoneNumberId(phoneNumberId);
      if (!conn) continue; // not one of ours
      if (!conn.config || !verifyMetaSignature({ appSecret: conn.config.appSecret, header: signature, body: raw })) {
        rejected++;
        continue;
      }
      const org = await helpdeskOrgById(conn.orgId);
      if (!org) continue;

      for (const m of messages.filter((x) => x.phoneNumberId === phoneNumberId)) {
        const phone = waPhone(m.from);
        if (!phone) continue;
        await ingestInbound({
          orgId: org.id,
          channel: "whatsapp",
          name: m.name ?? phone,
          email: "",
          phone,
          subject: `WhatsApp: ${m.text.replace(/\s+/g, " ").slice(0, 70)}`,
          body: m.text,
          externalId: `wa:${m.id}`,
          at: m.at,
        });
      }

      for (const s of statuses.filter((x) => x.phoneNumberId === phoneNumberId)) {
        const M = schema.ticketMessages;
        const [msg] = await db.select({ id: M.id, status: M.deliveryStatus }).from(M).where(and(eq(M.orgId, org.id), eq(M.externalId, `wa:${s.id}`))).limit(1);
        if (!msg || (RANK[s.status] ?? 0) <= (RANK[msg.status ?? ""] ?? 0)) continue;
        await db.update(M).set({ deliveryStatus: s.status, deliveryError: s.error }).where(and(eq(M.id, msg.id), eq(M.orgId, org.id)));
      }
    }
  } catch (e) {
    console.error("whatsapp webhook failed", e);
    return new Response("Temporary failure", { status: 500 });
  }
  return rejected && rejected === phoneIds.length ? new Response("Invalid signature", { status: 401 }) : new Response("OK");
}
