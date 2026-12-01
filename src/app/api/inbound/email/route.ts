import { channelSettings, helpdeskOrgBySlug, inboundAddress, inboundDomain, ingestInbound } from "@/lib/helpdesk-inbound";
import { cleanSubject, emailBodyText, extractTicketNumber, isAutoReply, parseAddress, parseResendInbound, referencedMessageIds, slugsFromRecipients, verifySvixSignature } from "@/lib/inbound";

/*
 * Resend Receiving webhook (`email.received`). The event only carries metadata, so the body is fetched with the
 * Resend API. Setup: add a receiving domain/subdomain in Resend (MX records), point a webhook at this URL and set
 * RESEND_INBOUND_WEBHOOK_SECRET (the webhook's signing secret, whsec_…). Mail to <workspace-slug>@INBOUND_EMAIL_DOMAIN
 * becomes a ticket, or a reply on the ticket named by the [#TCK-1001] subject token.
 */

const MAX_BODY = 512_000;
const ok = (extra: Record<string, unknown> = {}) => Response.json({ ok: true, ...extra });

type ReceivedEmail = { from?: string; subject?: string; text?: string | null; html?: string | null; headers?: Record<string, unknown>; message_id?: string; authentication?: { dmarc?: string } };

async function fetchReceivedEmail(id: string): Promise<ReceivedEmail | null> {
  const key = process.env.RESEND_API_KEY;
  if (!key) return null;
  const res = await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Resend returned ${res.status} fetching received email`);
  return (await res.json()) as ReceivedEmail;
}

export async function POST(req: Request) {
  const secret = process.env.RESEND_INBOUND_WEBHOOK_SECRET;
  if (!secret) return new Response("Inbound email is not configured.", { status: 503 });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return new Response("Payload too large", { status: 413 });
  const raw = await req.text();
  if (raw.length > MAX_BODY) return new Response("Payload too large", { status: 413 });

  const valid = verifySvixSignature({
    secret,
    id: req.headers.get("svix-id"),
    timestamp: req.headers.get("svix-timestamp"),
    signature: req.headers.get("svix-signature"),
    body: raw,
  });
  if (!valid) return new Response("Invalid signature", { status: 401 });

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  const meta = parseResendInbound(payload);
  const domain = inboundDomain();
  if (!meta || !domain) return ok({ ignored: "event" });

  try {
    let org = null;
    for (const slug of slugsFromRecipients(meta.recipients, domain)) {
      const candidate = await helpdeskOrgBySlug(slug);
      if (candidate && (await channelSettings(candidate.id)).emailEnabled) {
        org = candidate;
        break;
      }
    }
    if (!org) return ok({ ignored: "recipient" });

    const full = await fetchReceivedEmail(meta.emailId);
    const from = parseAddress(full?.from ?? meta.from);
    if (!from || from.email === inboundAddress(org.slug)) return ok({ ignored: "sender" });
    if (isAutoReply(full?.headers, from.email)) return ok({ ignored: "auto-reply" });

    const body = full ? emailBodyText(full) : "";
    const spoofed = full?.authentication?.dmarc === "fail";
    const notes = [
      ...(meta.attachmentNames.length ? [`Attachments were not stored: ${meta.attachmentNames.join(", ")}`] : []),
      ...(spoofed ? ["This email failed DMARC authentication, so it was not added to an existing ticket."] : []),
      ...(!full ? ["The email body could not be fetched (RESEND_API_KEY is not set)."] : []),
    ];
    const subject = full?.subject ?? meta.subject;
    const messageId = meta.messageId ?? (full?.message_id ? full.message_id.replace(/^<|>$/g, "").toLowerCase() : null);

    const res = await ingestInbound({
      orgId: org.id,
      channel: "email",
      name: from.name,
      email: from.email,
      subject: cleanSubject(subject),
      body: body || "(empty message)",
      externalId: `email:${messageId ?? meta.emailId}`,
      ticketNumber: extractTicketNumber(subject),
      referencedExternalIds: referencedMessageIds(full?.headers),
      untrusted: spoofed,
      notes,
    });
    return ok({ ticket: res.number, created: res.created, duplicate: res.duplicate });
  } catch (e) {
    console.error("inbound email failed", e);
    return new Response("Temporary failure", { status: 502 });
  }
}
